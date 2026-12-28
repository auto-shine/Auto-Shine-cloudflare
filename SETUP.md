# AutoShine: Cloudflare Pages setup

The production site runs on Cloudflare Pages. Follow the current Cloudflare
instructions in this file.

## Booking notifications

Each booking request is stored in D1, added to the Apple `Work` calendar and emailed
to the owner. It remains a request: Jake contacts the customer to confirm it. No
admin approval or automatic customer confirmation email is needed.

Availability reserves one hour either side of calendar events. It rechecks the
calendar before storing a request; if the calendar cannot be read, customers are
asked to try again or contact Jake. This recheck is not an atomic lock, so two
simultaneous requests may still need manual resolution. Check the calendar before
confirming bookings.

The contact form sends enquiries to the owner via Resend, with the customer's email
as the reply-to address. Photos are sent separately by email or WhatsApp. If sending
fails, the form asks the customer to contact Jake directly; enquiries are not stored.

In the Cloudflare Pages project, configure the following for the production
environment (and separately for preview if needed):

- `DB`: the D1 database binding in `wrangler.toml`, with the bookings table from
  `schema.sql`.
- `APPLE_CALDAV_URL`, `APPLE_USERNAME` and `APPLE_CALENDAR_NAME`: the Apple calendar
  server, Apple ID and calendar name. The non-secret defaults are in `wrangler.toml`.
- `APPLE_APP_SPECIFIC_PASSWORD`: the Apple app-specific password, stored as a secret.
- `RESEND_API_KEY`: a Resend API key, stored as a secret.
- `EMAIL_FROM` and `EMAIL_TO`: the verified Resend sender and the inbox receiving
  bookings and enquiries, respectively. Their non-secret defaults are in `wrangler.toml`.
  The sender domain is `notifications.auto-shine.co.uk`; the receiving inbox remains
  `jake@auto-shine.co.uk`. Verify the sender domain in Resend and make sure the key has
  sending access. Configure the preview secret separately before testing the form there.

## Admin dashboard

The mobile-first dashboard is served at `/admin`. It shows Apple `Work` calendar
events alongside D1 bookings, adds manual WhatsApp bookings to that calendar, and
prepares review messages for you to check and send yourself. It does not send email
or WhatsApp messages automatically. Opening a draft does not prove that it was sent.
Today's bookings can be confirmed or completed from the overview. Deleting a booking
from the list permanently removes its D1 record but leaves any Apple Calendar event
unchanged.

Do not deploy the dashboard until each production prerequisite below is verified:

1. In Cloudflare Access, verify an application protects `/admin*` and `/api/admin*`
   on every public website hostname, with an allow rule limited to
   `jake@auto-shine.co.uk`. The app also checks the signed Access JWT itself; missing
   settings or an invalid JWT deny access, including on alternate Pages origins.
2. Set these non-secret variables in the `[vars]` section of `wrangler.toml`:
   - `ADMIN_ACCESS_ISSUER`: the exact HTTPS Cloudflare Access team issuer, for example
     `https://your-team.cloudflareaccess.com`.
   - `ADMIN_ACCESS_AUD`: the Access application's Audience (AUD) tag, not its name.
   The code additionally allows only `jake@auto-shine.co.uk`. Since this project
   manages environment variables through Wrangler, commit this change and deploy
   it rather than adding these values in the Pages dashboard. Configure preview
   variables separately if you intend to use preview deployments.
3. Apply the dashboard migration to the existing remote D1 database before deploying:
   `npx wrangler d1 migrations apply auto-shine-bookings --remote`
   Do not apply this migration to a database already created from the updated
   `schema.sql`; it adds columns that schema already contains.
4. Verify the existing Apple calendar variables and `APPLE_APP_SPECIFIC_PASSWORD`
   secret work in production. A quick-add saves the booking first; if Apple's
   calendar write then fails, it reports the error and offers a retry with a stable
   event ID to avoid duplicate calendar entries.
5. Confirm the Google review URL in `public/admin/index.html` is the correct business
   review page before sending drafts. No customer data is included in the static page.

After these checks, deploy through the existing Cloudflare Pages project and test
with a clearly identified test booking. Confirm it appears in both D1 and the `Work`
calendar, then remove the test booking/event. Do not treat the dashboard as protected
until the Access app and server-side JWT checks have both been verified.

### Ntfy me phone alerts

The Ntfy me app from ntfyme.net is a different service from ntfy.sh. Set its
token as a Cloudflare Pages production secret named `NTFYME_TOKEN`, then deploy.
Never commit or share the token. The booking function sends a generic message,
without customer details, to Ntfy me's `https://ntfyme.net/msg` API. Enable
notifications in the app and on the phone, then make a test booking and check both
the phone alert and Work calendar. If the app uses message filters, ensure they
allow the booking messages. A successful API response is not proof of phone delivery.
Check the app's current free-tier limits before relying on the service.

If publishing to Ntfy me fails, the function attempts the ntfy.sh topic below when
configured. A successful Ntfy me publish suppresses the ntfy.sh alert to avoid
duplicate notifications. The function logs publish failures without logging tokens.

### Free ntfy.sh phone alerts

The Cloudflare booking endpoint can also send a generic push alert through ntfy.
This is independent of email. To enable it:

1. In the ntfy app, subscribe to a new, long random topic on `https://ntfy.sh`.
   Use only letters, numbers, `_` and `-`, with no spaces or URL. Enable app and
   topic notifications in your phone settings.
2. In Cloudflare Pages, add `NTFY_TOPIC` as a production secret containing exactly
   the same topic name, and redeploy. Configure preview separately if testing there.
   Do not commit the topic or share it publicly.
3. Send a test message to the topic using the ntfy app or ntfy website. Confirm
   that your phone receives it, then make a test booking after deploying the site.
   Check for the push alert and the event in the Work calendar; delete the test event.

Anyone who knows an ntfy.sh topic can read or publish messages to it. Booking alerts
therefore contain no customer details: open the calendar for those. If the calendar
write fails, the alert says so and the customer is asked to contact Jake. Delivery
by ntfy to a phone is not guaranteed by a successful publish; check phone notification
permissions, battery restrictions, subscription server and the topic if alerts do not
arrive. Cloudflare function logs show missing/invalid topic and publish failures.

Never commit passwords or API keys. After updating environment settings, deploy the
site and make a real test request. Check that the owner email arrives, the event
appears at the correct local time in the Work calendar, and Jake can contact the
customer. Remove the test event afterwards.

If the calendar fails or both email and push fail, the request remains saved and the
customer is asked to contact Jake on WhatsApp instead of submitting it again. A calendar failure is
also mentioned in the owner email if email succeeds. Check Cloudflare Pages function
logs for `Calendar write failed` or `Booking email failed` and the booking ID.
If a calendar write failed, check the calendar before adding the event manually:
a network error can occur after Apple has accepted it.
