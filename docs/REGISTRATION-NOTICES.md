# Store notifications for seller registration

When a seller submits an application through a registration link, the store can
receive a short email. The link opens `/intake/sellers/registrations`. Sign in
and select the correct store to review the queue. The message includes the
store name and pending total. It never includes the application, a seller's
name, contact details, a private registration link or an access token.

## Store controls

Under **Settings → Seller registration**, owners and administrators can turn
store notifications off or back on. Staff can read this setting. The default
is on. It is independent of newsletter consent, replies to approved sellers
and the registration link itself. Disabling mail leaves the dashboard and
navigation counts and the existing submission and review history intact.

Check the contact address and language in the published store profile. The
worker uses that address only. With no contact address, it waits. The template
falls back to English if the language is unavailable. The number in each
message is the full pending count at the time of the claim, including older
applications.

## Operator setup

Hosted and self-hosted installations use the same flow.

1. Apply both registration notice migrations before updating the application.
   Use the existing store mail configuration for Resend, including the verified
   sender, recipient allowlist, server key and the trusted `NEXT_PUBLIC_APP_URL`.
   Keep the recipient list restricted to test mailboxes during verification.
2. Use a separate, confirmed Auth worker account with no store memberships.
   Supply `KOMISIO_REGISTRATION_NOTICES_EMAIL` and
   `KOMISIO_REGISTRATION_NOTICES_PASSWORD` as server-only secrets. Use the
   ordinary Supabase publishable key. Do not assign a service role.
3. In a trusted database operator session, bind that account's UUID as `$1`
   in `select komisio_private.configure_registration_notices($1::uuid, true)`.
   No account receives this authority during migration. Applications from
   before activation do not trigger catch-up.
4. Configure `CRON_SECRET` (at least 16 characters). The hosted schedule
   calls `GET /api/automation/registration-notices` every ten minutes. On
   other hosts, use a scheduler with the same interval and the secret as a
   bearer token. Responses contain totals or fixed status codes only.

## Delivery and recovery

Only a new application schedules an immediate check. Replaying a request or
resubmitting while pending does not initiate another worker sign-in.
Direct database submissions and interruptions before claim are covered by
the scheduled check. It processes up to ten stores per tick. The two paths
share a store lock, a rolling limit of five attempts per hour per store and
one delivery key per claim. Concurrent pending applications can share a notice.
Overflow waits until capacity returns. It needs no further submission.
A reviewed application cannot trigger a new notice.

A claim is permission for one send. Delivery restrictions, provider failures
and interruptions after claim consume the slot. An uncertain result is never
automatically resent. A review or opt-out after claim cannot recall that send.
Check the provider's restricted delivery log and the authenticated queue.
The database records claims, not provider outcomes. The hourly limit applies
to store notices independently of seller communications.
Do not reset claims to replay mail.

To pause the worker, use the same operator call with `false`. Let in-flight
sends finish, then remove the credentials if rolling back. Keep the migration
and claim history. Re-enabling a store or the worker starts a fresh window
for new applications. It does not reset the hourly cap.

Run the database, concurrency and unit suites on a disposable installation.
The seller registration browser spec exercises the preference independently
of marketing consent, the linked application and the staff queue. For a live
rollout, confirm the verified sender, account access, scheduled catch-up and
provider delivery with an authorized test mailbox first.
