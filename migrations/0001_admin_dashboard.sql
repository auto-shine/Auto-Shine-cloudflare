ALTER TABLE bookings ADD COLUMN source TEXT NOT NULL DEFAULT 'online';
ALTER TABLE bookings ADD COLUMN review_status TEXT NOT NULL DEFAULT 'not_ready';
ALTER TABLE bookings ADD COLUMN calendar_sync_status TEXT NOT NULL DEFAULT 'unknown';
