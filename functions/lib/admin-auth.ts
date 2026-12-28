type AccessEnvironment = {
  ADMIN_ACCESS_ISSUER?: string;
  ADMIN_ACCESS_AUD?: string;
};

type AccessJwk = JsonWebKey & { kid?: string; alg?: string; use?: string };
type AccessClaims = {
  aud?: string | string[];
  email?: string;
  exp?: number;
  iss?: string;
  nbf?: number;
};

type CachedKeys = { keys: AccessJwk[]; expiresAt: number };
type AuthResult = { ok: true } | { ok: false; status: 401 | 503; message: string };

const OWNER_EMAIL = 'jake@auto-shine.co.uk';
const KEY_CACHE_TTL_MS = 5 * 60 * 1000;
const keyCache = new Map<string, CachedKeys>();

function normalizeIssuer(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      !/^[a-z0-9-]+\.cloudflareaccess\.com$/i.test(url.hostname) ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    ) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function decodeBase64Url(value: string) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeJsonPart<T>(value: string): T {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))) as T;
}

async function loadKeys(issuer: string, refresh = false) {
  const cached = keyCache.get(issuer);
  if (!refresh && cached && cached.expiresAt > Date.now()) return cached.keys;

  const response = await fetch(`${issuer}/cdn-cgi/access/certs`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Access key lookup failed with HTTP ${response.status}`);

  const data = await response.json() as { keys?: AccessJwk[] };
  if (!Array.isArray(data.keys) || data.keys.length === 0) throw new Error('Access key response is invalid');
  keyCache.set(issuer, { keys: data.keys, expiresAt: Date.now() + KEY_CACHE_TTL_MS });
  return data.keys;
}

async function keyFor(issuer: string, kid: string) {
  let keys = await loadKeys(issuer);
  let key = keys.find((candidate) => candidate.kid === kid && candidate.kty === 'RSA');
  if (!key) {
    keys = await loadKeys(issuer, true);
    key = keys.find((candidate) => candidate.kid === kid && candidate.kty === 'RSA');
  }
  return key;
}

export async function authenticateAdminRequest(request: Request, env: AccessEnvironment): Promise<AuthResult> {
  const issuer = normalizeIssuer(String(env.ADMIN_ACCESS_ISSUER || '').trim());
  const audience = String(env.ADMIN_ACCESS_AUD || '').trim();
  if (!issuer || !audience) {
    return { ok: false, status: 503, message: 'Admin Access verification is not configured.' };
  }

  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return { ok: false, status: 401, message: 'Admin access required.' };

  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) {
    return { ok: false, status: 401, message: 'Admin access required.' };
  }

  let header: { alg?: string; kid?: string };
  let claims: AccessClaims;
  let signature: Uint8Array;
  try {
    header = decodeJsonPart(parts[0]);
    claims = decodeJsonPart(parts[1]);
    signature = decodeBase64Url(parts[2]);
  } catch {
    return { ok: false, status: 401, message: 'Admin access required.' };
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return { ok: false, status: 401, message: 'Admin access required.' };
  }

  let jwk: AccessJwk | undefined;
  try {
    jwk = await keyFor(issuer, header.kid);
  } catch (error) {
    console.error('Admin Access signing-key lookup failed', error);
    return { ok: false, status: 503, message: 'Admin Access verification is temporarily unavailable.' };
  }
  if (!jwk) return { ok: false, status: 401, message: 'Admin access required.' };

  let validSignature = false;
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    validSignature = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      signature,
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
  } catch {
    return { ok: false, status: 401, message: 'Admin access required.' };
  }
  if (!validSignature) return { ok: false, status: 401, message: 'Admin access required.' };

  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    claims.iss !== issuer ||
    !audiences.includes(audience) ||
    typeof claims.exp !== 'number' ||
    claims.exp <= now ||
    (typeof claims.nbf === 'number' && claims.nbf > now + 30) ||
    String(claims.email || '').trim().toLowerCase() !== OWNER_EMAIL
  ) {
    return { ok: false, status: 401, message: 'Admin access required.' };
  }

  return { ok: true };
}
