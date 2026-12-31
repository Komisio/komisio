# Shopify adapter

## Operator controls for a Shopify connection

Hosted and self-hosted installations use the same commands. No store is
enabled by migration. Apply the migrations and update all server instances
and workers before granting access. Drain earlier versions first.

| Path                                    | Server control                                                                                                                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local preview                           | Explicit preview allowlist, role and support checks. No external traffic.                                                                                                          |
| Review and approval                     | Private media pilot membership and current owner or admin. No publication.                                                                                                         |
| Product export                          | Connected store, owner or admin, sync settings and image preference. Legacy export is the default. A separate write grant reserves the reviewed path and blocks the legacy writer. |
| Manual and scheduled order reads        | Owner or admin, or a scoped automation grant for scheduled pulls. The scheduler cannot export products.                                                                            |
| POS import, setup and connection checks | Current connection and role. A pause also gates new order pages and Shopify POS links at insertion.                                                                                |

Each dispatch reads the current operator event and credential revision.
A pause stops further requests. A request already handed to Shopify can
still finish. Local intake, sales, returns, payouts, evidence and reporting
stay available. Order imports need catching up after resume. Disconnect,
authorization of a connection and mandatory privacy webhooks remain
available. Other providers have independent credentials and automation
grants. This switch applies only to Shopify.

Use a trusted database operator session. Never grant the command to the app.
Bind the tenant UUID and inspect the latest event before each change.
Use zero as the expected sequence for the first action.

```sql
select seq, action, recorded_at from komisio_private.shopify_controls
 where tenant_id = :tenant order by seq desc limit 1;
select komisio_private.control_shopify(:tenant, :expected_seq, :action);
```

- For `enable`, start a transaction and lock the tenant first with
  `select id from public.tenants where id = :tenant for update`. Check the
  connected domain and installation ID again in that transaction. Commit
  only after enabling the intended installation. Require the media pilot
  and a compatible reviewed writer.
  If that writer is unavailable, product export stops. A replacement
  connection requires an explicit grant. Refreshing a token preserves it.
- Use `pause` immediately on suspected errors. Stop retries and let in-flight
  calls drain. Check pending and unknown export receipts against the exact
  product, SKU, images, publication channels and inventory in Shopify.
  Check the last imported order watermark. Keep paused if any outcome is
  uncertain. Record corrections through normal commands, never by editing rows.
- Once verified, use `reconcile` to attest the outcome, then explicitly
  `resume` with the returned sequence. A fresh pause invalidates that
  attestation. Restart from fresh state and check the first order page.
- To roll back, first resolve pending work. Use `disable` to return to the
  legacy writer before removing pilot membership. Pause again if necessary.
  Retain the audit trail. No command changes Shopify listings by itself.

## Publish an approved gallery on a new product

This is an opt-in engine path behind the existing Shopify export action.
The preview stays local. It never grants approval. A server caller must
explicitly approve an ordered selection using the media commands below.
There is no automatic conversion from a browser preview to approval.

1. Apply the migrations and deploy matching workers. Enable image sync,
   allow media approval and grant reviewed writes for a verified development
   installation using the controls above. Check the shop, location and
   configured sales channels before the first export. Never test on live stock.
2. Start with a new item, approve the gallery and export. The first call
   creates a draft with a single tracked variant. Each subsequent step
   checks the store, grant, approval, active price and item. Only approved
   JPEG copies leave storage. Temporary upload markers become the product
   title before activation. A completed reorder job still requires a fresh
   read of the entire ordered gallery, SKU and tracked quantity.
3. On a pending result, use the same export action. The journal binds each
   sealed receipt to its store, item, export and step. If a response was
   lost, the writer looks for its own marker before proceeding. A definitive
   rejection without media allows another upload. A pending processing job
   stays in draft and is polled again. Retrying a completed export returns
   the existing product. No retry sets inventory quantities.
4. If the selection or credentials changed, stop the old request and obtain
   fresh approval. Identical web copies can resume. Different copies, extra
   media, failed processing, external edits or an unknown reorder job need
   manual reconciliation. Pause the connection and inspect the product and
   journal. For a confirmed failed attachment, remove only the failed copy
   from the draft in Shopify. Confirm any other missing known IDs really
   are absent before attesting reconciliation and resuming. Retry fills
   those slots with approved copies while retaining the other media.
   Never assume an upload with no response and no visible marker failed.
   A known rejection without a product permits a new creation after another
   SKU check. Never delete or overwrite unrecognized media. Reviewed
   products remain fenced from the legacy writer even on rollback.
   Preserve the credential key needed to verify completion receipts.
5. Activation and channel publication are separate requests. An uncertain
   activation can already be visible. Check Shopify and retry to verify the
   active product and finish channel publication. A pause cannot recall a
   request already sent. No automatic unpublish or inventory reset occurs.

For release verification, select a subset of three distinct synthetic
photos with the last one as cover. Inspect the Shopify development store
before and after processing. Check draft visibility, the exact cover and
order, one SKU and the original tracked quantity after two retries.
Check each intended channel and archive the fixture. Verify POS visibility
on a device separately. Provider processing times and sales channel behavior
are outside the local fixtures.

## Optional photo selection preview

The item photo tab can show an ordered preview before publishing is available.
Set the server-only `KOMISIO_SHOPIFY_PHOTO_PREVIEW_TENANTS` to a comma-separated
list of exact store UUIDs. Missing, empty or malformed lists disable it, and
there is no wildcard. Restart the server or redeploy with the updated environment.
Remove a store and restart or redeploy to stop offering it on the next page load.
The active store must be on the list and the signed-in member must be its owner
or admin. Support sessions are excluded.

Open the photo tab and choose the Shopify preview. Each selection adds a
photo to the end of the list. The first photo is the cover. The draft
starts empty, even if the gallery has a main photo. Only the ordered
photo IDs are saved in this tab, separately for each login, role, store
and item. Signing out clears drafts. A new login cannot resume a previous
session. Role changes take effect on the next authenticated page load.

Only photos still in the gallery can be restored. To recover from a stale
draft, clear the selection and select the photos again. With browser
storage blocked, the preview works in memory while it is open.

Hosted and self-hosted installations use the same switch. The preview
does not upload media or change the main photo, Shopify sync, permissions,
inventory or published products. Do not use this switch to authorize
publication.

## Approved photo versions

Approval is a separate, optional engine operation. The local preview never
calls it. There is no publish button or automated upload in this step.
Existing hosted and self-hosted stores keep the single-image integration.

After applying the additive migration, a database operator can enable
approval for a specific store by adding its tenant UUID to
`komisio_private.shopify_media_pilots`. Removing that row pauses reads and
approvals without deleting any evidence. No client has access to that table.
Only verified owners and administrators with an active Shopify connection
can use the media commands. Support sessions are excluded.

1. Read `readShopifyMedia` and retain its full context alongside the user's
   selection. A product can still be unpublished. If legacy status is
   `review`, stop and reconcile the earlier export against Shopify.
2. On explicit confirmation, call `approveShopifyMedia` with that context,
   the current store and item IDs, a fresh request UUID and one to twenty
   ordered gallery photo IDs. The first is the intended cover.
3. For an interrupted save, retry the same request and selection. If the
   context changed, reload and obtain fresh confirmation. Reauthorization,
   gallery edits, product changes and newer approvals invalidate old reads.
4. Use `readApprovedShopifyWebCopy` with the approved request UUID, photo ID
   and version. The stored
   reference is the JPEG recipe, byte count and SHA-256 digest. The engine
   regenerates the copy from private storage and verifies the exact bytes
   and approval before returning it. No extra storage objects are written.
   If a source disappears or encoding changes, stop and approve a new version.
   Metadata is stripped. Review visible details in the photo separately.

The legacy import produces candidates, never proof of ownership. A
store user could have supplied the recorded identifier. Keep every such
link on hold until a database operator independently verifies a matching
Komisio upload receipt against the shop, product, media and source photo.
A matching filename, existing Shopify image or product alone is insufficient.
If evidence is missing, leave the link unconfirmed. Never adopt manual images.

After verifying one upload, an operator can call the private function
`komisio_private.confirm_shopify_media_origin` with that tenant UUID,
intent UUID, current connection revision, shop domain, product GID,
media GID and source photo UUID. The function rechecks that exact link
and cannot confirm a different record in bulk. Repeated calls are safe.
Conflicting product history and source-managed POS items stop approval.
No approval authorizes inventory changes, publishing or deleting media.

## Privacy request queue

The three mandatory compliance topics have separate POST endpoints under
`/api/integrations/shopify/privacy/`: `data-request`, `customer-redact` and
`shop-redact`. Each verifies the raw-body HMAC with `SHOPIFY_CLIENT_SECRET`
before parsing or signing in. Invalid signatures return 401; storage failures
return 503 so Shopify can retry. A 200 means durable receipt only.

The host provisions a dedicated confirmed Auth identity, registers its UUID
using `komisio_private.register_shopify_privacy_actor(uuid)` as the database
operator, and sets `SHOPIFY_WEBHOOK_EMAIL` and `SHOPIFY_WEBHOOK_PASSWORD`.
This identity has no automatic tenant membership, token-read permission or
service-role access. Do not reuse a staff login. `KOMISIO_CREDENTIAL_KEY`
encrypts minimized customer/order references; request payloads are never logged.

Shop domains bind through immutable successful connection history, including
disconnected shops. The receiver cannot supply a tenant ID. If several stores
previously connected the same shop, each gets a request. Unmatched receipts are
visible only to a verified platform host through the host-page queue link.
Repeated webhook delivery IDs are recorded once, including simultaneous retries.
An identical payload from a later delivery remains a separate request.

Owners/admins use `/intake/integrations/privacy` to review requests, their due
dates and append-only handling history. A note is required for each outcome;
stale decisions are rejected. Completed means a person recorded an action, not
that Komisio automatically erased or disclosed data. Accounting data is never
deleted by this queue. The host must arrange manual triage and track deadlines;
this slice does not send alerts or implement a payload-retention cleanup policy.

Before public submission: provision and test the receiver, register the three
subscriptions in the Shopify app version, verify a real delivery, complete the
disclosure/erasure and retention procedures, support installation initiated in
Shopify, and obtain protected customer data approval for order/refund access.
Do not mark the app as collecting no customer data merely because customer
contact fields are not queried. The queue alone is not App Store readiness.

References: [mandatory privacy webhooks](https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance),
[protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data).

## Online store and Shopify POS

One tenant connection supports the online store, Shopify POS or both. Before
starting sync, the owner/admin chooses an active Shopify inventory location and
the publication for each selected channel. Choices are verified against the
connected shop and saved through the engine with an expected revision. Two
simultaneous saves cannot silently overwrite each other. The setup UI is
translated into all eight application languages.

The first export or order pull locks these choices. Changing channels later
requires a reviewed migration of inventory and order history; there is no
self-service move. Settings survive disconnect, and reconnect cannot bind them
to a different Shopify shop. Previously synchronized connections retain their
legacy behavior until deliberately migrated.

New products receive the printed item reference as barcode, one tracked unit at
the selected location, and publication to the chosen channels. Updates and
recovered products do **not** reset inventory quantities: a price change cannot
replenish a unit already sold in POS. Publication failure records an uncertain
export; retry reconciles the SKU before updating and publishing again. Komisio
does not remove publications managed directly in Shopify.

Orders retain sourceName and retailLocation. With configured settings, new
orders outside the selected web/POS channel are held as channel; POS orders
with another or missing location are held as location. Both remain evidence
and advance the pull cursor. Matching orders use the existing sale and return
rules. Unknown items in mixed carts remain held; POS support does not change
financial rules. Existing recorded orders still receive their refunds.

The UI and synthetic adapter/database tests cover these changes. Real Shopify
POS checkout, scanner behavior and publication permissions require a development
shop acceptance test before claiming live POS support. Shopify inventory policy
alone is not a verified guarantee against overselling across disconnected tills.

References: [Order source and retail location](https://shopify.dev/docs/api/admin-graphql/latest/objects/Order),
[product publishing](https://shopify.dev/docs/apps/build/sales-channels/product-publishing),
[POS inventory](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/inventory-management/track-and-adjust-inventory).

## Store-owned accounts

Each tenant can connect its own myshopify.com shop from /intake/integrations.
The host configures SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET and
KOMISIO_CREDENTIAL_KEY, and registers /api/integrations/shopify/callback
with Shopify. A deployment pilot tenant is no longer required. The registered
app must allow installation by the intended merchants. Owner/admin chooses
the shop; signed state and Shopify's callback HMAC bind authorization to it
and to the tenant. Tokens remain encrypted per tenant. Scheduled order pulls
enumerate accepted tenant grants; connecting does not enable automation.
Provider app approval/distribution is not proven by synthetic tests.

Shopify is an additional sales channel. The adapter follows the same contract: accepted items go
out as products with stock and photos, completed orders come back as sales
with the seller's credit computed by the engine, and every provider
interaction is recorded as an intent and an outcome. Nothing is repriced or
paid by the adapter.

## What Shopify requires of Komisio

Shopify no longer allows merchants to create custom apps with a token in
their own admin (checked 2026-09-15). A store connects a registered app
through the authorization code grant, so Komisio needs one app in Shopify's
Dev Dashboard, registered by Inority AB, with:

- redirect URL `https://app.komisio.com/api/integrations/shopify/callback`
  (and the staging origin during the pilot);
- scopes `read_orders`, `write_products`, `write_inventory`,
  `read_locations`, `read_publications`, `write_publications`;
- the client id and secret as `SHOPIFY_CLIENT_ID` and
  `SHOPIFY_CLIENT_SECRET` in Vercel, plus `KOMISIO_CREDENTIAL_KEY` for tenant token encryption. Existing installations must reconnect to grant publication scopes.

New connections explicitly request expiring offline access tokens using
`expiring=1` during code exchange. Shopify requires these for new public apps
created on or after April 1, 2026. Both tokens are stored encrypted; the existing
revision-bound refresh operation renews access before expiry. Legacy stored
non-expiring credentials are not silently migrated by this change.
See [Shopify's requirement](https://shopify.dev/changelog/posts/expiring-offline-access-tokens-required-for-public-apps-april-1-2026).

Callback failures log only the stage, safe error code and optional HTTP status.
No OAuth codes, tokens, query strings or provider bodies are logged. The visible
`SHOPIFY_AUTH_REQUIRED` message alone cannot distinguish a missing callback code,
a token-exchange rejection and an Admin API authentication refusal.

Owner actions: register the app and create a development store, then set
the three variables. Until then the integrations page shows which
configuration is missing and nothing is sent.

## Step 1: connection (delivered)

Migration `20260916290000`: `shopify_connections` (one shop per store,
domain pinned, sealed token, scope, expiry, revision) and
`shopify_connection_events` (connected, refreshed, checked, refused,
disconnected). Functions `store_shopify_connection`,
`read_shopify_connection` (owner or admin, ciphertext), `shopify_connection_status`
(any member, never the token), `record_shopify_check`, `disconnect_shopify`.
A direct update or delete of the connection is refused by trigger.

`extensions/shopify/auth.ts`: shop domain rule, authorisation URL, callback
hmac verification (constant time), code exchange at the shop, one GraphQL
call (`shop`) on Admin API 2026-07. `lib/engine/shopify-connection.ts`:
start (signed state naming the shop), complete (state, hmac, shop match,
seal, store), check, disconnect. Routes under `/api/integrations/shopify`.
The integrations page has a Shopify section for owners and admins: enter
the shop's myshopify domain, connect, check, disconnect.

## Step 2: products out (delivered 2026-09-15)

Migration `20260916320000`, pgTAP `0102`, `extensions/shopify/products.ts`,
`lib/engine/shopify-products.ts`, one more action (`exportItem`) on the
Shopify route, and a "Products in Shopify" section on the integrations page.

- **One product, one variant per item.** `productSet` (synchronous) with the
  default option (Title / Default Title), title from the item's origin
  (draft or purchase; the reference `I-XXXXXXXX` when blank), the category
  as product type, status ACTIVE, price from the current price in major
  units, sku `K-<item id>`, `inventoryPolicy: DENY`, a tracked inventory
  item and one unit at the selected location. Legacy connections without explicit settings use the first active location that fulfils online orders, else the first active one. No photo yet: reception
  photos live in private storage and Shopify needs a public URL or a staged
  upload; that is a follow-up.
- **Intent before request, outcome after.** `prepare_shopify_product` records
  the payload once per item and price (replay returns the same row); the
  application makes the request; `finish_shopify_product` records `synced`
  with the product, variant and inventory item ids, `failed` (nothing
  reached Shopify, or Shopify refused with user errors) or `unknown` (the
  answer was lost). Both tables are immutable (`IMMUTABLE_SHOPIFY`) and
  readable by every member; only owners and admins export.
- **Never two products for one item.** An export is an update when the item
  has a synced product (the id is carried into the new export row). When no
  product is known, the engine looks the sku up in the shop first
  (`productVariants(query: "sku:...")`), so a lost answer or a product made
  by hand in the shop is updated rather than duplicated; two variants with
  the same sku stop the export (`SHOPIFY_SKU_AMBIGUOUS`).
- **Markdowns.** A new price makes the item a candidate again; the export
  names the known product and `productSet` replaces its variant with the
  new price. Sold and ended items are never candidates.
- **Token renewal.** Expiring offline tokens are renewed two minutes before
  expiry with the refresh token at the same token endpoint; the new pair is
  stored through `refresh_shopify_tokens` bound to the connection revision
  read before the call. A connection replaced in between refuses the store
  (recorded as a `refused` event); Shopify keeps the old refresh token valid
  until the new one is used, so a refused store costs nothing.

## Step 3: orders in (delivered 2026-09-15)

Migration `20260916330000`, pgTAP `0103`, `extensions/shopify/orders.ts`,
`lib/engine/shopify-orders.ts`, route actions `pullOrders` and
`retryOrder`, and an "Orders from Shopify" section on the integrations page.

- **One page per pull.** Up to 50 paid, partially refunded or refunded orders,
  sorted by `UPDATED_AT` from the watermark. Explicit GraphQL
  `MAX_COST_EXCEEDED` rejections reduce the request batch size; provider cursors
  join smaller batches into the same engine page. Other errors stop the pull.
  The 2026-07 `Order.refunds` field is a list without pagination arguments.
  Nested order/refund lines must be complete: a `hasNextPage` response stops
  the pull rather than recording a partial sale or refund. No failed read
  records the page or advances its watermark. The watermark starts
  at the connection time and moves to the newest `updatedAt` on the page;
  an order seen again is skipped by its id, so the overlap at the watermark
  costs nothing. Each pull is one request id; a replay records nothing new
  and a request id reused with other content is refused.
- **Evidence, then facts.** `record_shopify_order_page` validates the page
  (`komisio_private.valid_shopify_order`), stores each new order once
  (`shopify_orders`: id, name, time, currency, amount, status flags, lines
  with sku, description, quantity, line total), matches each line's sku
  `K-<item id>` to an item of the store, and records the sale for an order
  whose lines all match, one unit each, in the store's currency, paid, not
  cancelled, not a test order: `record_sale` with provider `shopify`, the
  order id as external id and the order name in the reference. Anything
  else is held with a reason (`test`, `cancelled`, `financial_status`,
  `currency`, `quantity`, `unknown_sku`, `missing_item`, `ambiguous_item`).
  A sale the engine refuses (for example `ITEM_ALREADY_SOLD`) is an outcome
  row with the code; `reconcile_shopify_order` retries it later. An order
  whose amount, lines or status changed in Shopify after it was stored is
  flagged once (`SHOPIFY_ORDER_CHANGED`) and left to a person; refunds are
  not turned into returns yet.
- **Test orders.** A development shop only produces test orders, so a
  deployment says whether they count: `SHOPIFY_ACCEPT_TEST_ORDERS=true`
  (staging only) records them as sales; the evidence still marks them as
  test orders. Production leaves the variable unset and holds them.
- **Refunds as returns (2026-09-15).** Migration `20260916350000`, pgTAP
  `0105`. The order query also covers partially refunded and refunded
  orders (they were paid, so the sale stands) and carries each order's
  refunds: id, time, amount and lines with sku and the refunded amount
  (subtotal plus tax, the tax-inclusive line price when the whole line is
  refunded). Each refund is stored once (`shopify_refunds`); each refund
  line whose sku is a sold Komisio item on that order becomes a return of
  the sale line through the existing return rule, recorded by the private
  return core so the scheduled pull can do it too. What the rule refuses
  (partial amount, line already returned) and what cannot be matched (no
  sale, foreign line) is an outcome row with the code, shown on the order
  and counted as held. A refund never counts as a changed order.
- **Product photo (2026-09-15).** After a product is synced, the item's
  first reception photo (same selection as the Zettle image) is uploaded
  once: `stagedUploadsCreate` (resource IMAGE, POST), the bounded JPEG
  derivative posted to the staged target, `productCreateMedia` on the
  product. One intent row per item (`shopify_product_images`) holds the
  media id or the last failure code; a media id is never replaced. Items
  without a reception photo (purchases, imports) have no image. A photo
  failure never fails the export; the next export retries it.
- **Scheduled pull (2026-09-15).** Migration `20260916340000`, pgTAP `0104`,
  `lib/engine/shopify-automation.ts`, `/api/automation/shopify-pull` every
  quarter hour (`vercel.json`). The owner switches it on per store as an
  automation grant with scope `shopify_pull` (the switch sits under the
  orders section). The scope opens exactly the sealed connection read,
  token renewal, the watermark and page recording, plus the private sale
  core; no export, check, disconnect or retry. One run per store and
  quarter hour is reserved before any request, so a duplicate cron delivery
  never calls Shopify twice, and the run ends as `received`, `complete` or
  `failed`; the outcome must agree with the recorded page. The button
  remains for a pull on demand.

## Verification

Channel/location setup: pgTAP `0147`, unit `shopify-settings`, `shopify-products` and `shopify-orders`, browser `shopify-setup`, and the concurrent settings-save test in `test:concurrency`. Provider calls in these tests use synthetic responses.

Step 1: `supabase/tests/0099_shopify_connection.test.sql` and
`tests/unit/shopify-connection.test.ts` (domain rule, issues, hmac, code
exchange and shop read against fixtures, state and shop binding, sealed
storage, expired token).

Step 2: `supabase/tests/0102_shopify_products.test.sql` (prepare replay per
price, payload shape, outcome validation and immutability, markdown carries
the product id, revision-bound renewal, staff read only) and
`tests/unit/shopify-products.test.ts` (input shape, location choice, create,
update by known id, reconcile by sku, lost answer recorded as unknown,
refusal recorded as failed, no location, renewal before export, reconnect
without refresh token, connection changed under renewal).

Refunds and photos: `supabase/tests/0105_shopify_refunds_images.test.sql`
(whole-line refund to return, replay stores nothing twice, partial and
foreign refunds held with the code, refused sale leaves the refund held,
public return command unchanged, image intent per item, product required,
failure then media id, media id never replaced, staff read only) and
`tests/unit/shopify-images.test.ts` (staged upload and media attach, no
photo, already synced, failure codes, refund evidence amounts).

Scheduled pull: `supabase/tests/0104_shopify_automation.test.sql` (unknown
scope refused, no run without a shop, reservation and duplicate delivery,
another tenant denied, what the scope opens and what it does not, outcome
must match the page, sale and page name the identity, revocation closes
every door) and `tests/unit/shopify-automation.test.ts` (received, complete,
duplicate skips Shopify, failure outcome without provider text, cron
boundary: unconfigured, wrong secret, pilot only, sign-out on failure).

Step 3: `supabase/tests/0103_shopify_orders.test.sql` (watermark from the
connection, cursor conflict, replay, request conflict, matched order to
sale, five hold reasons, sold item again held with the engine's code, retry,
changed order flagged once, immutability, staff read only) and
`tests/unit/shopify-orders.test.ts` (öre parsing, evidence shape, mixed
currency, watermark, pull query and page recording, empty page, replay).

Verify connection, product export, paid-order import, refunds and product
photos against a development shop before live use. Local fixtures do not prove
that the operator's provider registration or inventory locations are configured.
