import { createCalendarEvent, getCalendarEvents } from '../../lib/apple-caldav.ts';
import { conflictsWithBusy, BUFFER_MS } from '../../lib/availability.ts';
import { getDurationMinutes, SERVICE_DEFS, type ServiceCode, type Size } from '../../lib/booking.ts';
import { parseDateKey, parseTimeLabel, partsInZone, zonedToMs } from '../../../lib/time.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isSize = (value: string): value is Size => value === 'S' || value === 'M' || value === 'L';
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

function calendarCredentials(env: Record<string, unknown>) {
  const caldavUrl = text(env.APPLE_CALDAV_URL);
  const username = text(env.APPLE_USERNAME);
  const password = text(env.APPLE_APP_SPECIFIC_PASSWORD);
  const calendarName = text(env.APPLE_CALENDAR_NAME);
  return caldavUrl && username && password && calendarName
    ? { caldavUrl, username, password, calendarName }
    : null;
}

async function parseBody(request: Request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function listBookings(env: Record<string, any>) {
  if (!env.DB) return Response.json({ error: 'Database not configured.' }, { status: 500 });
  try {
    const rows = await env.DB.prepare(`
      SELECT id, status, customer_name, phone, email, postcode, car_details,
             service_code, service_name, size, booking_date, booking_time,
             booking_start, booking_end, total_price, notes, source,
             review_status, calendar_sync_status
      FROM bookings
      ORDER BY booking_start DESC
      LIMIT 500
    `).all();
    const credentials = calendarCredentials(env);
    let calendarEvents: Array<Record<string, unknown>> = [];
    let calendarError: string | null = null;
    if (credentials) {
      try {
        const now = Date.now();
        calendarEvents = await getCalendarEvents(
          credentials,
          { start: now - 24 * 60 * 60 * 1000, end: now + 8 * 24 * 60 * 60 * 1000 },
          { includeDetails: true },
        );
      } catch (error) {
        console.error('Admin Work calendar read failed', error);
        calendarError = 'Could not read the Work calendar. The agenda may show saved bookings only.';
      }
    }
    return Response.json({
      bookings: rows.results,
      calendarEvents,
      calendarConfigured: Boolean(credentials),
      calendarAvailable: Boolean(credentials) && !calendarError,
      calendarError,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Admin booking list failed', error);
    return Response.json({ error: 'Could not load bookings.' }, { status: 500 });
  }
}

async function addWhatsAppBooking(request: Request, env: Record<string, any>) {
  if (!env.DB) return Response.json({ error: 'Database not configured.' }, { status: 500 });
  const credentials = calendarCredentials(env);
  if (!credentials) {
    return Response.json({ error: 'Apple Calendar is not configured. No booking was saved.' }, { status: 503 });
  }

  const body = await parseBody(request);
  if (!body) return Response.json({ error: 'A valid JSON request is required.' }, { status: 400 });

  const customerName = text(body.customerName);
  const phone = text(body.phone);
  const email = text(body.email);
  const serviceCode = text(body.serviceCode).toUpperCase() as ServiceCode;
  const sizeValue = text(body.size).toUpperCase();
  const size = isSize(sizeValue) ? sizeValue : null;
  const date = text(body.date);
  const time = text(body.time);
  const postcode = text(body.postcode).toUpperCase();
  const vehicle = text(body.vehicle);
  const notes = text(body.notes);
  const price = Number(body.price);

  if (!customerName || customerName.length > 100) {
    return Response.json({ error: 'Enter a customer name up to 100 characters.' }, { status: 400 });
  }
  if (phone.length > 40 || (email && (email.length > 254 || !EMAIL_PATTERN.test(email)))) {
    return Response.json({ error: 'Enter a valid phone number and email address.' }, { status: 400 });
  }
  if (!Object.prototype.hasOwnProperty.call(SERVICE_DEFS, serviceCode) || !size) {
    return Response.json({ error: 'Choose a valid service and vehicle size.' }, { status: 400 });
  }
  if (!Number.isInteger(price) || price < 0 || price > 10000) {
    return Response.json({ error: 'Enter a whole-number price from £0 to £10,000.' }, { status: 400 });
  }
  if (postcode.length > 20 || vehicle.length > 120 || notes.length > 1000) {
    return Response.json({ error: 'Vehicle, postcode, or notes are too long.' }, { status: 400 });
  }

  const dateParts = parseDateKey(date);
  const minutes = parseTimeLabel(time);
  if (!dateParts || minutes === null) {
    return Response.json({ error: 'Choose a valid date and time.' }, { status: 400 });
  }

  const startMs = zonedToMs({
    ...dateParts,
    h: Math.floor(minutes / 60),
    mi: minutes % 60,
  }, 'Europe/London');
  const localStart = partsInZone(startMs, 'Europe/London');
  if (localStart.y !== dateParts.y || localStart.m !== dateParts.m || localStart.d !== dateParts.d ||
      localStart.h !== Math.floor(minutes / 60) || localStart.mi !== minutes % 60) {
    return Response.json({ error: 'That local time does not exist because of the clock change. Choose another time.' }, { status: 400 });
  }

  const durationMinutes = getDurationMinutes(serviceCode, size);
  const endMs = startMs + durationMinutes * 60 * 1000;
  let events: Array<{ start: string; end: string }>;
  try {
    events = await getCalendarEvents(credentials, {
      start: startMs - BUFFER_MS,
      end: endMs + BUFFER_MS,
    });
  } catch (error) {
    console.error('Admin calendar availability check failed', error);
    return Response.json({ error: 'Could not check the Work calendar. No booking was saved.' }, { status: 503 });
  }
  if (conflictsWithBusy(startMs, endMs, events)) {
    return Response.json({ error: 'That time conflicts with the Work calendar. Choose another time.' }, { status: 409 });
  }

  const bookingId = crypto.randomUUID();
  const serviceName = SERVICE_DEFS[serviceCode].name;
  const carDetails = [vehicle, postcode].filter(Boolean).join(' · ');
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();

  try {
    await env.DB.prepare(`
      INSERT INTO bookings (
        id, status, customer_name, phone, email, postcode, zone, car_details,
        service_code, service_name, size, booking_date, booking_time, booking_start,
        booking_end, total_price, notes, add_ons, source, review_status,
        calendar_sync_status, created_at, updated_at
      ) VALUES (?, 'confirmed', ?, ?, ?, ?, 'MANUAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]',
        'whatsapp', 'not_ready', 'pending', datetime('now'), datetime('now'))
    `).bind(
      bookingId, customerName, phone, email, postcode, carDetails, serviceCode,
      serviceName, size, date, time, startIso, endIso, price, notes,
    ).run();
  } catch (error) {
    console.error('Admin booking save failed', error);
    return Response.json({ error: 'Could not save this booking. It was not added to the calendar.' }, { status: 500 });
  }

  try {
    await createCalendarEvent({
      ...credentials,
      title: `${serviceName} - ${customerName}`,
      description: [
        'Source: WhatsApp',
        `Customer: ${customerName}`,
        `Phone: ${phone || 'Not provided'}`,
        `Email: ${email || 'Not provided'}`,
        `Vehicle: ${vehicle || 'Not provided'}`,
        `Postcode: ${postcode || 'Not provided'}`,
        `Notes: ${notes || 'None'}`,
      ].join('\n'),
      startIso,
      endIso,
      location: postcode,
      eventId: bookingId,
    });
    await env.DB.prepare(`
      UPDATE bookings SET calendar_sync_status = 'synced', updated_at = datetime('now')
      WHERE id = ?
    `).bind(bookingId).run();
  } catch (error) {
    console.error(`Admin calendar write failed for booking ${bookingId}`, error);
    try {
      await env.DB.prepare(`
        UPDATE bookings SET calendar_sync_status = 'error', updated_at = datetime('now')
        WHERE id = ?
      `).bind(bookingId).run();
    } catch (updateError) {
      console.error(`Admin calendar status update failed for booking ${bookingId}`, updateError);
    }
    return Response.json({
      error: 'The booking was saved, but Apple Calendar could not be updated. Retry calendar sync from the booking list.',
      bookingId,
      calendarSync: 'error',
    }, { status: 502 });
  }

  return Response.json({ bookingId, calendarSync: 'synced' }, { status: 201 });
}

async function updateBooking(request: Request, env: Record<string, any>) {
  if (!env.DB) return Response.json({ error: 'Database not configured.' }, { status: 500 });
  const body = await parseBody(request);
  if (!body) return Response.json({ error: 'A valid JSON request is required.' }, { status: 400 });

  const bookingId = text(body.bookingId);
  if (!bookingId || bookingId.length > 100) return Response.json({ error: 'A valid booking ID is required.' }, { status: 400 });

  let row: { status?: string; review_status?: string } | null;
  try {
    row = await env.DB.prepare('SELECT status, review_status FROM bookings WHERE id = ?')
      .bind(bookingId).first();
  } catch (error) {
    console.error('Admin booking lookup failed', error);
    return Response.json({ error: 'Could not load this booking.' }, { status: 500 });
  }
  if (!row) return Response.json({ error: 'Booking not found.' }, { status: 404 });

  try {
    if (body.status === 'confirmed') {
      if (!['requested', 'pending'].includes(String(row.status))) {
        return Response.json({ error: 'Only a requested booking can be confirmed.' }, { status: 409 });
      }
      await env.DB.prepare(`
        UPDATE bookings SET status = 'confirmed', updated_at = datetime('now')
        WHERE id = ? AND status IN ('requested', 'pending')
      `).bind(bookingId).run();
      return Response.json({ bookingId, status: 'confirmed' });
    }

    if (body.status === 'completed') {
      if (!['confirmed', 'approved'].includes(String(row.status))) {
        return Response.json({ error: 'Only a confirmed booking can be completed.' }, { status: 409 });
      }
      await env.DB.prepare(`
        UPDATE bookings
        SET status = 'completed', review_status = 'pending', updated_at = datetime('now')
        WHERE id = ? AND status IN ('confirmed', 'approved')
      `).bind(bookingId).run();
      return Response.json({ bookingId, status: 'completed', reviewStatus: 'pending' });
    }

    if (body.reviewStatus === 'asked') {
      if (row.status !== 'completed') {
        return Response.json({ error: 'Review follow-up is available only after a job is completed.' }, { status: 409 });
      }
      await env.DB.prepare(`
        UPDATE bookings SET review_status = 'asked', updated_at = datetime('now')
        WHERE id = ? AND status = 'completed'
      `).bind(bookingId).run();
      return Response.json({ bookingId, reviewStatus: 'asked' });
    }
  } catch (error) {
    console.error('Admin booking update failed', error);
    return Response.json({ error: 'Could not update this booking.' }, { status: 500 });
  }

  return Response.json({ error: 'Unsupported booking update.' }, { status: 400 });
}

async function deleteBooking(request: Request, env: Record<string, any>) {
  if (!env.DB) return Response.json({ error: 'Database not configured.' }, { status: 500 });
  const body = await parseBody(request);
  if (!body) return Response.json({ error: 'A valid JSON request is required.' }, { status: 400 });

  const bookingId = text(body.bookingId);
  if (!bookingId || bookingId.length > 100) return Response.json({ error: 'A valid booking ID is required.' }, { status: 400 });

  try {
    const result = await env.DB.prepare('DELETE FROM bookings WHERE id = ?').bind(bookingId).run();
    if (!result.meta?.changes) return Response.json({ error: 'Booking not found.' }, { status: 404 });
    return Response.json({ bookingId, deleted: true });
  } catch (error) {
    console.error('Admin booking delete failed', error);
    return Response.json({ error: 'Could not delete this booking.' }, { status: 500 });
  }
}

export const onRequest: PagesFunction = async ({ request, env }) => {
  if (request.method === 'GET') return listBookings(env);
  if (request.method === 'POST') return addWhatsAppBooking(request, env);
  if (request.method === 'PATCH') return updateBooking(request, env);
  if (request.method === 'DELETE') return deleteBooking(request, env);
  return Response.json({ error: 'Method not allowed.' }, {
    status: 405,
    headers: { Allow: 'GET, POST, PATCH, DELETE' },
  });
};
