import { authenticateAdminRequest } from './lib/admin-auth.ts';

export const onRequest: PagesFunction = async (context) => {
  const pathname = new URL(context.request.url).pathname;
  const isAdminPage = pathname === '/admin' || pathname.startsWith('/admin/');
  const isAdminApi = pathname === '/api/admin' || pathname.startsWith('/api/admin/');

  if (isAdminPage || isAdminApi) {
    const auth = await authenticateAdminRequest(context.request, context.env);
    if (!auth.ok) {
      const headers = new Headers({
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      if (isAdminApi) {
        headers.set('Content-Type', 'application/json; charset=utf-8');
        return new Response(JSON.stringify({ error: auth.message }), { status: auth.status, headers });
      }
      headers.set('Content-Type', 'text/plain; charset=utf-8');
      return new Response(auth.message, { status: auth.status, headers });
    }
  }

  const response = await context.next();
  if (isAdminPage || isAdminApi) {
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'private, no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  const contentType = response.headers.get('content-type') || '';

  if (!contentType.includes('text/html')) return response;

  const isBookingPage = /^\/book(?:\.html)?\/?$/.test(pathname);
  return new HTMLRewriter()
    .on('head', {
      element(element) {
        element.append('<script defer src="/js/tracking.js"></script>', { html: true });
        if (isBookingPage) element.append('<script defer src="/js/booking-enhancements.js"></script>', { html: true });
      },
    })
    .transform(response);
};
