# Reviewed Shopify publishing queue

An owner or administrator can prepare changes to a group of **existing active
products** and publish the approved fields together. The queue uses the
[single product comparison](SHOPIFY-LISTING.md) and its field limits.
It cannot create products, publish to a sales channel, adjust stock, change
prices or upload images. It does not need an AI provider.

## Prepare and publish

1. Save a title and description in the configured language. Fill in any
   optional public fields. The queue never falls back to another language,
   intake notes or private item data.
2. Finish the reviewed product export and approve the current web images for
   that product. Verify their order using the
   [published image workflow](SHOPIFY-ADAPTER.md#change-images-on-an-active-product).
   Resolve missing images or order differences there. Extra manual images
   after the selected sequence are preserved.
3. Open **Intake → Integrations → Shopify → Publishing queue**. Filter by
   status. Each page contains at most 20 drafts. The title opens the editor.
   Refresh returns to the first page. Status reflects the last observation,
   not a background read from Shopify.
4. Read the product, compare every difference and explicitly choose which
   values to keep or change. Approve at least one change. The approval is
   bound to the person, connection, item, draft version, language, image
   approval and observed Shopify values. Another administrator can cancel
   the approval or replace it after reviewing the item.
5. Select approved items on the current page and publish. Keep the page open.
   The browser submits one item at a time. Each outcome stays on the page
   until refresh, even if it no longer matches the filter. An item on hold
   does not prevent the next item from running. **Stop after this item**
   leaves subsequent approvals waiting. Cancel an individual approval to
   prevent it being used. Already dispatched edits may finish.

## Recovery

- **Verified** means that Komisio read back the approved changes, preserved
  the other observed fields and checked the same ordered media again.
  The server verifies sealed evidence before displaying completed or runnable
  work. Refresh after another tab changes a draft or cancels an approval.
  A stale claim before dispatch holds that row and the batch continues.
  A lost reply stops the batch until the operator checks the outcome.
- **Wait and retry** means Shopify throttled the request. Stop sending work
  to that store. Wait for capacity, select the unfinished items and start
  again. No task sleeps while holding a store lock. A retry accepts a prior
  write only when this approval's journal and the observed value agree.
  Changes to the source require another review. No automatic retries run.
- **On hold** requires attention. Refresh, open the item and follow the
  indicated action. Check the product link, public fields, image approval
  and integration status. For an interrupted request, compare again and
  [reconcile uncertain writes](SHOPIFY-LISTING.md#conflicts-and-recovery).
  An abandoned running claim requires a new comparison after ten minutes.
  Inspect the product before replacing an approval. Never reset receipts.
  If there are no remaining differences, no further write is necessary.
- Shopify applies SEO as a pair. The verified sibling is included on every
  SEO write. Avoid concurrent manual edits to the same fields. A change
  between the last read and a Shopify product update can still race.

## Operator controls

Hosted and self-hosted stores start with the queue off. Install the matching
application and migrations through `20270101150500`. Configure reviewed
Shopify publication, the published image pilot, image sync and an explicit
[listing language](SHOPIFY-LISTING.md#operator-controls). In a trusted
operator session, bind a single verified tenant and check one changed row.

```sql
update komisio_private.storefront_pilots
set queue_enabled = true
where tenant_id = :tenant and listing_language is not null and not queue_enabled;
```

Refresh any open editors. The pilot update rotates the activation, including
when disabling or re-enabling the queue. To pause all Shopify activity, use
the per-store integration pause and drain in-flight requests. To disable only
this queue or roll back the application, set `queue_enabled` to false for that
tenant first. Keep the additive migration and history. Reconcile observed
changes before enabling again. Do not retry an old browser request.

## Verification

Run the queue database tests, listing unit tests and the Storefront queue
scenario in `tests/e2e/item-photos.spec.ts`. The browser comparison uses
seven matched title and description pairs. Manual timing includes entering
and saving the fields, comparing them and applying the selection individually.
Queue timing includes comparing and approving existing drafts and the
per-item share of selection and dispatch. Both start on loaded pages and
use simulated provider responses. It measures automated browser handling,
excluding drafting time, human reading, page navigation and Shopify latency.
Measure with staff on representative inventory before projecting savings.
