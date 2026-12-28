# Store insights pilot

Use [Similar items](SIMILAR-ITEMS.md) for tenant setup and text indexing.
Apply migrations 20261222090000, 20261222110000 and 20261222130000 in order
before updating the web app. Enable intake and
include only approved stores in KOMISIO_SIMILAR_TENANTS on the server.
The database also requires each store to be in komisio_private.similar_stores.
No store is enrolled by the migration. Keep all keys server-side.

Staff, admins and owners can open Stock → Stock insights at
`/intake/insights`. Support visits and read-only users are excluded.
The forecast and market panel can operate without either AI service.
These features are separate from public Scan and seller inventory.

## Evidence at intake

In quick or bag reception, enter product terms under the price field and
choose **Price guide**. This mode searches sales from the last 365 days
directly. The ordinary text and hybrid searches still include unsold items.
Only completed, unreturned sales in the same store and currency with positive
final prices enter the ranking. The most recent sale breaks relevance ties.
Stale descriptions are skipped. The guide requires three distinct sold items
and considers up to six. Sale dates are shown in UTC.
The panel highlights evidence and shows the median and observed range.
For even samples the midpoint is rounded to the nearest minor unit, ties up.

The employee can keep typing and save while the guide runs. A response
never fills the field. **Use** or **Change price to** copies the displayed
amount without submitting the form. It can only copy an in-range amount
in the intake currency. **Undo price change** restores the previous field
value, even an empty field. Another manual edit or a new item clears undo.

Text search and a descriptive median work locally. The guide uses the same
optional query embedding allowance as hybrid search. To enable the additional
AI selection step for an approved store, configure all of the following.

- Set KOMISIO_RECEPTION_AI_PROVIDER=openai and provision a separately
  budgeted KOMISIO_PRICE_GUIDE_KEY. Keep assistance enabled in store policy.
- Set daily_guides in that store's similar_stores row to the approved number
  of attempts per UTC day. The default is zero. The counter reserves an
  attempt before the request, including failures. This is a call cap.
  Set provider spending controls separately. No Scan credits are charged.
- Check product descriptions for personal information before enabling.
  The selector receives the query and numbered descriptions via the
  Responses API with storage disabled. Filters skip recognizable contact
  patterns. Free text can still contain unrelated information. The request
  omits separate amount, seller, photo and identifier fields.

GPT-5.4-mini selects example numbers only. The server validates indexes
and calculates amounts from the retrieved rows. A refusal or fewer than
three distinct selected examples gives no AI suggestion. Missing quota,
provider errors and malformed output leave the separately labelled search
median available. Set daily_guides to zero to stop AI selection. Disable
embedding requests separately as described in the linked guide.

## Visual lookup

The app needs an operator-managed encoder. For a local machine with Python
3.11 or newer install the tested packages in a dedicated environment.

```sh
python -m pip install numpy==2.4.6 onnxruntime==1.30.0
```

Download the [pinned CLIP ViT-B/32 image encoder](https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/vision_model_int8.onnx)
outside the repository and set KOMISIO_CLIP_MODEL to its absolute path on
the encoder. The service verifies SHA-256
`0ab0c1b3ace708e539633af1744d5a95247fe4e14d3e08ff197ef82a6cb9bd93`.
Check local encoding with `node --import tsx scripts/test-clip.mjs`.
It starts a temporary process on loopback port 18791 with synthetic inputs.

1. Provision the same dedicated random ASCII token of at least 32 characters
   as KOMISIO_CLIP_TOKEN on the app server and encoder. Start
   `python scripts/clip-service.py` on the encoder. It binds to loopback
   port 8791 by default. For local Next.js set KOMISIO_CLIP_URL to
   `http://127.0.0.1:8791`. A separately hosted app requires a protected
   HTTPS origin forwarding only POST /encode to this service. Limit access,
   request sizes and concurrency. Keep request body logging off. Hosting
   the web app alone does not provision this process.
2. Enable image_search in the approved store's similar_stores row. An owner
   or admin selects **Index inventory photos**. Keep the page open. Each
   request checks at most 100 records and processes up to six photos.
   Repeating the operation discovers new and changed default photos and
   retries skipped images. The stop button preserves completed work.
3. Choose a JPEG or PNG up to 3 MiB. The server decodes, orients and crops it
   to 224 × 224 RGB. The encoder receives those pixels. Search photos and
   query vectors are transient. Only 512-component normalized vectors and
   identifiers of indexed stock photos are stored in the derived index.
4. Exact cosine ranking returns up to five candidates with current default
   photos in this store. Sold items, ended periods and detached photos are
   excluded at lookup. Verify the match before printing a label. Even a
   completely unrelated photo can have a nearest neighbour.

Disable image_search to stop lookups. Delete that store's derived rows in
komisio_private.item_image_vectors before changing model or preprocessing,
then rebuild. The scheduled job removes outdated default-photo vectors.
Removing a store's similar_stores row cascades to its derived search data
and market contribution. It leaves original business records intact.

## Forecast and comparison

The category view extrapolates 90 days of completed, unreturned item sales
to 30 days by dividing by three and rounding. The 30-day sale rate uses
items received 30–120 days ago so each had time to sell. Advice requires
a named category, at least 90 days of history and ten items in that cohort.
Intake is prioritized below projected demand and paused above twice that
level. Other categories stay steady. This baseline does not model seasonality,
stockouts, store closures, future deliveries or category renames.

Only owners can opt in to a comparison, for the current UTC month only.
The intake cohort covers three complete months ending two months before
the current month starts. For December that means July through September.
At least 20 items and five sales within 30 days are required. The store
shares a snapshot of the 30-day rate rounded to five percentage points and
the discrete median of those sale prices rounded to ten currency units.

The private snapshot records store, author, country, currency, month and
consent time for eligibility checks. Other participants can see only group
medians for the same country and currency. The store itself and related
chains, creators and consent authors are excluded. At least five remaining
stores with distinct networks, creators and authors are required. This is
a disclosure threshold, not a formal guarantee against inference. Reassess
before widening beyond the pilot. Withdrawing deletes the contribution.
Expired contributions no longer qualify at month rollover. Nightly cleanup
removes them. Withdraw before removing UI access or remove the enrollment.

## Evaluation before rollout

[Historical price replay](PRICE-REPLAY.md) runs the guide on held-out items
from a local snapshot. Compare both coverage and paired errors before
enabling the optional AI steps.

- Run the database suite and unit tests, including store_insights.test.sql
  and store-insights.test.ts. The regression test reception_price_evidence.test.sql
  checks that six better matching unsold items no longer displace three
  completed sales. Test the CLIP process separately.
- Hold out known sales and compare median absolute error, coverage, latency
  and cost per useful guide against local text search. Exclude the target and
  later sales from the historical test index.
- Photograph known stock under different angles and lighting. Measure top-one
  and top-five accuracy, then try absent items to assess misleading matches.
- Compare each forecast to the following 30 days. Record missing forecasts
  separately. Measure query time on representative store sizes before rollout.
