# Finds directory pilot

## Public scan pause

New public finds are disabled by default. Only an explicit server setting
`KOMISIO_PUBLIC_SCAN_ENABLED=true` permits public visit checks and uploads.
The switch is independent of store eligibility, which remains mandatory.
When paused, refuse public requests before location checks, photo processing
or inference. Preserve the directory, account-scoped private pilot, existing
find expiry, and withdrawal. Never convert a public upload to private.

## Scan cost estimates

The mobile report covers successful responses in the current collection.
Preserve older estimates separately when detailed usage is unavailable.
Compute standard USD estimates from provider input, cached input (a subset)
and output counts. Missing cache counts assume full cost and are flagged.
SEK is illustrative at 9.78 SEK/USD. No credits or invoices are changed.

The server aggregates provider-reported usage by UTC day, model, authenticated
pilot and purpose (wardrobe, private directory or public find). Count responses
even if decoding or saving subsequently fails. Requests without reported
usage are excluded. Recording is best effort, independent of publication.
No item identifiers, content, store, coordinates, prompts or media enter
these counters. Only platform hosts outside support visits can read the
last 30 UTC days. Account removal cascades to its aggregates.

A directory store is a physical shop, never a tenant, staff account or seller.
A find is a time-stamped observation. It is not evidence of availability or a sale.
No writes to inventory, finance, tenant membership or the seller directory are permitted.

Use English route segments in every locale: /stores, /stores/{country}/{slug}
and /api/v1/stores. ISO 3166-1 alpha-2 countries are lowercase in routes.
A store has a permanent UUID, country-scoped slug, source identity, ISO currency,
IANA time zone and BCP 47 content language. UI language never chooses currency
or changes identity. Source names, addresses and links remain in their original language.
Listing a shop does not imply consent to scan, participation or ownership.

The first directory source is Myrorna's Swedish store locator. Import factual
addresses and official links only. Review before publishing. No contacting stores,
linking accounts, closing absent entries or enabling scans on import.
A new source must resolve duplicates before insertion. Keep old slugs on refresh.

The directory is readable without a login. Central observations require explicit
per-session opt-in, an enabled physical store, the verified pilot account and
a server capability. Wardrobe scans and private previews stay private. A separate public option
requires consent for this visit, a participating store with verified coordinates
and a fresh device location. Never enable publication on directory import.

## Running a local pilot

Apply all Finds migrations on the local Supabase stack. They require pg_trgm
and pg_cron. Verify that the komisio-expire-finds job runs. The read deadline
is 168 hours from capture. The purge runs every ten minutes and cascades to the
separate preview table. This policy concerns the live pilot index, not database
backups, the device index or the model provider.

1. Save https://www.myrorna.se/butiker/ as UTF-8 HTML. Pass it to
   node scripts/myrorna-directory.mjs on stdin. Review its JSON output and
   check addresses, duplicate locations and terms of reuse before any rollout.
2. Feed the reviewed array to node scripts/import-directory.mjs on stdin.
   The script only validates by default. For local import, set FINDS_IMPORT_URL
   to the local Postgres database in a trusted process and add --apply. Never
   expose the import connection to the UI. Reimport matches source and source_key.
   This updates factual addresses and links without renaming URLs or overriding
   opt-in, hidden entries or a participating store's address.
3. Run the web app with local Supabase settings. Test /stores?lang=en,
   /stores?country=se&q=Malm%C3%B6 and /api/v1/stores?country=se&page=1.
   The API returns at most 24 entries and a next page number or null. Use
   scan=1 to restrict the result to enabled locations. The server app owns
   the routes in this change. A separate public-site host must connect them
   before advertising these URLs. Keep /stores and /stores/* in English.
4. For synthetic testing, enable scan_enabled for a fictional test store.
   Supply KOMISIO_FINDS_SERVER_KEY as an independent random 32-byte value
   encoded in 64 lowercase hex characters, server-side only. Provision the
   matching KOMISIO_SCAN_USER_ID in komisio_private.finds_pilots as owner_id,
   with key_digest equal to SHA-256 of the UTF-8 key string, using a trusted
   administrator and bound parameters. Never pass the key to a device.
   The existing mobile pilot and OpenAI connection are still required.
   Removing this row revokes central reads and writes for the pilot.
5. The mobile pilot lists only enabled Swedish-language SEK locations.
   Local shops keep the old request contract. A new find adds a find object
   with storeId, observedAt (UTC ISO timestamp) and consent private-preview-v1.
   The response must include saved=true. The authenticated finds action
   accepts storeId and optional q or id. A list returns up to 24 matches.
   A single id also returns one WebP preview. No camera footage is uploaded.

## Optional public pilot

Keep publish_enabled off by default. For a consenting test shop only, check
the address, coordinates and listing, enable scan_enabled and publish_enabled
and test visibility with a fictional item. Select the public mode explicitly
in the mobile client. The public-preview-v1 payload includes a foreground
location with accuracy in metres, timestamp in milliseconds and mocked=false.
Before paid inference the server checks the store, capture time, fix age
(60 s), reported horizontal uncertainty (at most 1,000 m) and the straight-line
distance from the reported point to the listed store (at most 1,000 m).
These are independent limits. This allows for poor reception indoors and
imperfect map pins. Multiple stores may qualify. The operator selects one.
The coordinates of the visit do not enter the index. Device assertions can
be spoofed. They cannot establish presence on their own.

Capture the full garment first. Private previews use the first frame.
For public finds the model must select an eligible overview. With no suitable
frame, publication fails closed. Automated filtering can miss private details.
Keep people, addresses on labels and other sensitive content out of frame.
A re-encoded WebP preview up to 640 pixels and 96 KiB is stored atomically
with the observation. Older private captures cannot be promoted.

GET /api/v1/finds returns up to 24 active public observations. Optional
filters are country, slug (with country), q and id. Use id and image=1 for
a single preview. The endpoint permits anonymous cross-origin reads and
sends no-store for both JSON and images. A pilot can withdraw an item from
the mobile client with the authenticated withdraw action. Stopping publication
for a store hides its listings. Copies saved by others cannot be recalled.

Before broad contributions, add abuse controls and durable quotas, moderation
and reporting, move high-volume media to object storage, replace deep offsets
with cursors and test each market's language, price and currency rules.
A find indicates when an item was seen. Availability must be checked in store.
