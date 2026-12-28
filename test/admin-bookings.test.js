import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/admin/bookings.ts';

const credentials = {
  APPLE_CALDAV_URL: 'https://caldav.icloud.com/',
  APPLE_USERNAME: 'owner@example.com',
  APPLE_APP_SPECIFIC_PASSWORD: 'test-secret',
  APPLE_CALENDAR_NAME: 'Work',
};

function makeDb({ rows = [], first = null, changes = 1 } = {}) {
  const calls = [];
  const prepared = [];
  return {
    calls,
    prepared,
    DB: {
      prepare(sql) {
        prepared.push(sql);
        return {
          all: async () => ({ results: rows }),
          bind(...values) {
            return {
              all: async () => ({ results: rows }),
              first: async () => first,
              run: async () => {
                calls.push({ sql, values });
                return { meta: { changes } };
              },
            };
          },
        };
      },
    },
  };
}

function calendarFetch({ event = '' } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), ...init });
    if (init.method === 'PUT') return new Response(null, { status: 201 });
    if (init.method === 'REPORT') {
      return new Response(`<d:multistatus><c:calendar-data>BEGIN:VCALENDAR\r\n${event}\r\nEND:VCALENDAR</c:calendar-data></d:multistatus>`, { status: 207 });
    }
    if (String(url).endsWith('/principal/')) {
      return new Response('<d:calendar-home-set><d:href>/home/</d:href></d:calendar-home-set>', { status: 207 });
    }
    if (String(url).endsWith('/home/')) {
      return new Response('<d:response><d:href>/home/work/</d:href><d:displayname>Work</d:displayname><d:resourcetype><c:calendar/></d:resourcetype></d:response>', { status: 207 });
    }
    return new Response('<d:current-user-principal><d:href>/principal/</d:href></d:current-user-principal>', { status: 207 });
  };
  return { calls, fetch };
}

test('admin booking list returns saved bookings and Apple Work calendar events', async () => {
  const record = { id: 'one', status: 'requested', source: 'online' };
  const db = makeDb({ rows: [record] });
  const start = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  const formatIcsDate = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const fakeCalendar = calendarFetch({
    event: `BEGIN:VEVENT\r\nUID:external-event\r\nDTSTART:${formatIcsDate(start)}\r\nDTEND:${formatIcsDate(end)}\r\nSUMMARY:Personal appointment\r\nEND:VEVENT`,
  });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = fakeCalendar.fetch;
  try {
    const response = await onRequest({ request: new Request('https://site.example/api/admin/bookings'), env: { ...db, ...credentials } });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data.bookings, [record]);
    assert.equal(data.calendarConfigured, true);
    assert.equal(data.calendarAvailable, true);
    assert.equal(data.calendarEvents[0].uid, 'external-event');
    assert.equal(data.calendarEvents[0].summary, 'Personal appointment');
    assert.match(db.prepared[0], /SELECT id, status/);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('calendar read failures leave the booking list available and report the missing agenda data', async () => {
  const db = makeDb({ rows: [{ id: 'one' }] });
  const oldFetch = globalThis.fetch;
  const oldConsoleError = console.error;
  globalThis.fetch = async () => { throw new Error('test network failure'); };
  console.error = () => {};
  try {
    const response = await onRequest({
      request: new Request('https://site.example/api/admin/bookings'),
      env: { ...db, ...credentials },
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data.bookings, [{ id: 'one' }]);
    assert.equal(data.calendarAvailable, false);
    assert.match(data.calendarError, /could not read the Work calendar/i);
  } finally {
    globalThis.fetch = oldFetch;
    console.error = oldConsoleError;
  }
});

test('WhatsApp quick-add saves a confirmed record and writes a stable event to Work', async () => {
  const db = makeDb();
  const fakeCalendar = calendarFetch();
  const oldFetch = globalThis.fetch;
  globalThis.fetch = fakeCalendar.fetch;
  try {
    const response = await onRequest({
      request: new Request('https://site.example/api/admin/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Alex Taylor',
          phone: '07700900123',
          email: 'alex@example.com',
          serviceCode: 'EFD',
          size: 'M',
          date: '2027-07-12',
          time: '10:00',
          postcode: 'CV8 1AB',
          vehicle: 'Blue Ford Fiesta',
          price: 100,
          notes: 'WhatsApp booking',
        }),
      }),
      env: { ...db, ...credentials },
    });
    const data = await response.json();
    const insert = db.calls.find((call) => call.sql.includes('INSERT INTO bookings'));
    const put = fakeCalendar.calls.find((call) => call.method === 'PUT');
    assert.equal(response.status, 201);
    assert.equal(data.calendarSync, 'synced');
    assert.ok(insert);
    assert.equal(insert.values[1], 'Alex Taylor');
    assert.equal(insert.values[6], 'EFD');
    assert.equal(insert.values[9], '2027-07-12');
    assert.equal(insert.values[10], '10:00');
    assert.equal(insert.values[11], '2027-07-12T09:00:00.000Z');
    assert.equal(insert.values[13], 100);
    assert.equal(insert.sql.includes("'whatsapp'"), true);
    assert.equal(insert.sql.includes("'confirmed'"), true);
    assert.ok(put.url.includes(`/autoshine-${data.bookingId}.ics`));
    assert.ok(put.body.includes(`UID:${data.bookingId}@autoshine.co.uk`));
    assert.match(put.body, /Source: WhatsApp/);
    assert.ok(db.calls.some((call) => call.sql.includes("calendar_sync_status = 'synced'")));
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('WhatsApp quick-add refuses a calendar conflict before saving', async () => {
  const db = makeDb();
  const fakeCalendar = calendarFetch({
    event: 'BEGIN:VEVENT\r\nUID:busy\r\nDTSTART:20270712T080000Z\r\nDTEND:20270712T090000Z\r\nSUMMARY:Existing job\r\nEND:VEVENT',
  });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = fakeCalendar.fetch;
  try {
    const response = await onRequest({
      request: new Request('https://site.example/api/admin/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Alex Taylor',
          serviceCode: 'EFD',
          size: 'M',
          date: '2027-07-12',
          time: '10:00',
          price: 100,
        }),
      }),
      env: { ...db, ...credentials },
    });
    const data = await response.json();
    assert.equal(response.status, 409);
    assert.match(data.error, /conflicts with the Work calendar/i);
    assert.equal(db.calls.length, 0);
    assert.equal(fakeCalendar.calls.some((call) => call.method === 'PUT'), false);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('WhatsApp quick-add rejects malformed input without contacting Apple Calendar', async () => {
  const db = makeDb();
  const response = await onRequest({
    request: new Request('https://site.example/api/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Alex Taylor',
        serviceCode: '__proto__',
        size: 'M',
        date: '2027-02-31',
        time: '10:00',
        price: 100,
      }),
    }),
    env: { ...db, ...credentials },
  });
  assert.equal(response.status, 400);
  assert.equal(db.calls.length, 0);
});

test('booking status transitions are constrained and completed jobs enter review follow-up', async () => {
  const db = makeDb({ first: { status: 'confirmed', review_status: 'not_ready' } });
  const response = await onRequest({
    request: new Request('https://site.example/api/admin/bookings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookingId: 'booking-id', status: 'completed' }),
    }),
    env: db,
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.status, 'completed');
  assert.equal(data.reviewStatus, 'pending');
  assert.match(db.calls[0].sql, /review_status = 'pending'/);
});

test('admin can delete a booking by ID', async () => {
  const db = makeDb();
  const response = await onRequest({
    request: new Request('https://site.example/api/admin/bookings', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookingId: 'booking-id' }),
    }),
    env: db,
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(data, { bookingId: 'booking-id', deleted: true });
  assert.match(db.calls[0].sql, /^DELETE FROM bookings WHERE id = \?$/);
  assert.deepEqual(db.calls[0].values, ['booking-id']);
});

test('admin booking deletion rejects invalid IDs and reports missing records', async () => {
  const invalidDb = makeDb();
  const invalid = await onRequest({
    request: new Request('https://site.example/api/admin/bookings', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookingId: '' }),
    }),
    env: invalidDb,
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalidDb.calls.length, 0);

  const missingDb = makeDb({ changes: 0 });
  const missing = await onRequest({
    request: new Request('https://site.example/api/admin/bookings', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookingId: 'unknown' }),
    }),
    env: missingDb,
  });
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'Booking not found.' });
});
