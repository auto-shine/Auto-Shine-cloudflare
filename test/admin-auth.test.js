import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { authenticateAdminRequest } from '../functions/lib/admin-auth.ts';
import { onRequest as middleware } from '../functions/_middleware.ts';

const issuer = 'https://autoshine-test.cloudflareaccess.com';
const audience = 'autoshine-admin-test';
const keyPair = await webcrypto.subtle.generateKey({
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
}, true, ['sign', 'verify']);
const publicKey = { ...await webcrypto.subtle.exportKey('jwk', keyPair.publicKey), kid: 'test-key', alg: 'RS256', use: 'sig' };
const originalFetch = globalThis.fetch;

function base64Url(value) {
  return Buffer.from(value).toString('base64url');
}

async function token(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', kid: 'test-key', typ: 'JWT' }));
  const claims = base64Url(JSON.stringify({
    iss: issuer,
    aud: [audience],
    email: 'jake@auto-shine.co.uk',
    exp: now + 300,
    nbf: now - 1,
    ...overrides,
  }));
  const input = `${header}.${claims}`;
  const signature = await webcrypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    keyPair.privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${Buffer.from(signature).toString('base64url')}`;
}

test('admin Access verification fails closed when configuration or assertion is missing', async () => {
  const noConfig = await authenticateAdminRequest(new Request('https://site.example/admin'), {});
  assert.deepEqual(noConfig, { ok: false, status: 503, message: 'Admin Access verification is not configured.' });

  const noAssertion = await authenticateAdminRequest(
    new Request('https://site.example/api/admin/bookings'),
    { ADMIN_ACCESS_ISSUER: issuer, ADMIN_ACCESS_AUD: audience },
  );
  assert.equal(noAssertion.ok, false);
  assert.equal(noAssertion.status, 401);
});

test('admin Access verification accepts only a signed owner token for the configured issuer and audience', async () => {
  globalThis.fetch = async (url) => {
    assert.equal(String(url), `${issuer}/cdn-cgi/access/certs`);
    return Response.json({ keys: [publicKey] });
  };
  try {
    const assertion = await token();
    const valid = await authenticateAdminRequest(
      new Request('https://site.example/admin', { headers: { 'Cf-Access-Jwt-Assertion': assertion } }),
      { ADMIN_ACCESS_ISSUER: issuer, ADMIN_ACCESS_AUD: audience },
    );
    assert.deepEqual(valid, { ok: true });

    const wrongAudience = await token({ aud: ['another-application'] });
    const deniedAudience = await authenticateAdminRequest(
      new Request('https://site.example/admin', { headers: { 'Cf-Access-Jwt-Assertion': wrongAudience } }),
      { ADMIN_ACCESS_ISSUER: issuer, ADMIN_ACCESS_AUD: audience },
    );
    assert.equal(deniedAudience.ok, false);
    assert.equal(deniedAudience.status, 401);

    const wrongEmail = await token({ email: 'other@example.com' });
    const deniedEmail = await authenticateAdminRequest(
      new Request('https://site.example/admin', { headers: { 'Cf-Access-Jwt-Assertion': wrongEmail } }),
      { ADMIN_ACCESS_ISSUER: issuer, ADMIN_ACCESS_AUD: audience },
    );
    assert.equal(deniedEmail.ok, false);
    assert.equal(deniedEmail.status, 401);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('admin routes are blocked by middleware when the Access configuration is missing', async () => {
  let continued = false;
  const response = await middleware({
    request: new Request('https://pages.dev/admin/index.html'),
    env: {},
    next: async () => {
      continued = true;
      return new Response('private admin page', { headers: { 'content-type': 'text/html' } });
    },
  });
  assert.equal(response.status, 503);
  assert.equal(continued, false);
});

test('authorized admin responses are not cached or passed through public tracking injection', async () => {
  const assertion = await token();
  const oldFetch = globalThis.fetch;
  const oldHtmlRewriter = globalThis.HTMLRewriter;
  globalThis.fetch = async () => Response.json({ keys: [publicKey] });
  globalThis.HTMLRewriter = class {
    constructor() {
      throw new Error('Public HTML rewriting must not run for admin pages.');
    }
  };
  try {
    const response = await middleware({
      request: new Request('https://site.example/admin', {
        headers: { 'Cf-Access-Jwt-Assertion': assertion },
      }),
      env: { ADMIN_ACCESS_ISSUER: issuer, ADMIN_ACCESS_AUD: audience },
      next: async () => new Response('<html>private dashboard</html>', {
        headers: { 'content-type': 'text/html' },
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(await response.text(), '<html>private dashboard</html>');
  } finally {
    globalThis.fetch = oldFetch;
    if (oldHtmlRewriter === undefined) delete globalThis.HTMLRewriter;
    else globalThis.HTMLRewriter = oldHtmlRewriter;
  }
});

test('non-admin routes keep using the existing middleware response path', async () => {
  let continued = false;
  const response = await middleware({
    request: new Request('https://pages.dev/'),
    env: {},
    next: async () => {
      continued = true;
      return new Response('public page', { headers: { 'content-type': 'text/plain' } });
    },
  });
  assert.equal(response.status, 200);
  assert.equal(continued, true);
});
