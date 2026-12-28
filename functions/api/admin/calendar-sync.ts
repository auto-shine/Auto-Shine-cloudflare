import { createCalendarEvent } from '../../lib/apple-caldav.ts';

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

export const onRequest: PagesFunction = async ({ request, env }) => {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed.' }, { status: 405, headers: { Allow: 'POST' } });
  }
  if (!env.DB) return Response.json({ error: 'Database not configured.' }, { status: 500 });

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return Response.json({ error: 'A valid JSON request is required.' }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'A valid JSON request is required.' }, { status: 400 });
  }

  const bookingId = text(body.bookingId);
  if (!bookingId || bookingId.length > 100) return Response.json({ error: 'A valid booking ID is required.' }, { status: 400 });

  const credentials = {
    caldavUrl: text(env.APPLE_CALDAV_URL),
    username: text(env.APPLE_USERNAME),
    password: text(env.APPLE_APP_SPECIFIC_PASSWORD),
    calendarName: text(env.APPLE_CALENDAR_NAME),
  };
  if (!credentials.caldavUrl || !credentials.username || !credentials.password || !credentials.calendarName) {
    return Response.json({ error: 'Apple Calendar is not configured.' }, { status: 503 });
  }

  let row: Record<string, unknown> | null;
  try {
    row = await env.DB.prepare(`
      SELECT id, source, status, calendar_sync_status, customer_name, phone, email,
             postcode, car_details, service_name, booking_start, booking_end, notes
      FROM bookings WHERE id = ?
    `).bind(bookingId).first();
  } catch (error) {
    console.error('Admin calendar retry lookup failed', error);
    return Response.json({ error: 'Could not load this booking.' }, { status: 500 });
  }
  if (!row) return Response.json({ error: 'Booking not found.' }, { status: 404 });
  if (row.source !== 'whatsapp') {
    return Response.json({ error: 'Calendar retry is available only for WhatsApp quick-add jobs.' }, { status: 409 });
  }
  if (row.calendar_sync_status === 'synced') {
    return Response.json({ bookingId, calendarSync: 'synced' });
  }

  try {
    await createCalendarEvent({
      ...credentials,
      title: `${text(row.service_name)} - ${text(row.customer_name)}`,
      description: [
        'Source: WhatsApp',
        `Customer: ${text(row.customer_name)}`,
        `Phone: ${text(row.phone) || 'Not provided'}`,
        `Email: ${text(row.email) || 'Not provided'}`,
        `Vehicle: ${text(row.car_details) || 'Not provided'}`,
        `Postcode: ${text(row.postcode) || 'Not provided'}`,
        `Notes: ${text(row.notes) || 'None'}`,
      ].join('\n'),
      startIso: text(row.booking_start),
      endIso: text(row.booking_end),
      location: text(row.postcode),
      eventId: bookingId,
    });
    await env.DB.prepare(`
      UPDATE bookings SET calendar_sync_status = 'synced', updated_at = datetime('now')
      WHERE id = ?
    `).bind(bookingId).run();
    return Response.json({ bookingId, calendarSync: 'synced' });
  } catch (error) {
    console.error(`Admin calendar retry failed for booking ${bookingId}`, error);
    try {
      await env.DB.prepare(`
        UPDATE bookings SET calendar_sync_status = 'error', updated_at = datetime('now')
        WHERE id = ?
      `).bind(bookingId).run();
    } catch (updateError) {
      console.error(`Admin calendar retry status update failed for booking ${bookingId}`, updateError);
    }
    return Response.json({ error: 'Apple Calendar could not be updated. Check the calendar settings and try again.' }, { status: 502 });
  }
};
