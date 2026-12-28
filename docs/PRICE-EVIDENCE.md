# Price evidence

The store's own comparable sales show what an item was accepted at and what
it later sold for. The `price_evidence` read described here supplies facts
for a person or an agent to cite; it does not generate a suggestion or fetch
external prices. Separate [AI assistance](RECEPTION-ASSISTANCE.md) can use
pricing evidence when proposing a price.

## Read

`price_evidence(tenant, category, text, days)`: members of any role.
Returns the store's currency, the window, up to twenty sold items (newest
first) with title and category from the item's origin (inspection draft,
reception review or purchase), accepted price, sold price, number of
markdown steps applied, accepted and sold dates and days to sale; plus a
summary with count, median, lowest and highest sold price and average days
to sale. Returned items are excluded. Category matches exactly, case
insensitive; text matches anywhere in the title; either may be empty.

## Surfaces

- Inspection page: a panel under the saved draft, prefilled with the
  draft's category.
- Reception page: the same panel with a small form for category and text.
- MCP `komisio_read_price_evidence` under `reception:read`, marked
  `isNotAPrice`; the agent cites matches in a reception proposal's price
  rationale, and staff still approve.
- MCP `komisio_propose_price_change` under `lifecycle:propose`: a new price
  for one accepted item that must cite this read (category, query, days,
  count, median). The tool re-reads the evidence, refuses a stale citation
  and stages a one-item `bulkItemUpdate` at medium risk with the citation in
  the reason; a different person approves.

## Scope of the store-sales read

This read has no cross-store data, external market prices, computed suggestion
or image similarity. That scope does not describe the separate AI pricing
and external comparison features.

## Verification

`supabase/tests/0062_price_evidence.test.sql`: category and text filters,
returned items excluded, median and range, accepted next to sold, the
window, bounds and tenant denial.

## Replaying the intake guide

Use [historical price replay](PRICE-REPLAY.md) to compare text retrieval,
hybrid retrieval and AI selection against later sales. That simulation
reconstructs evidence at acceptance. The saved-estimate audit below uses
a different cohort and measures the estimates that were actually recorded.

## Offline pilot evaluation

Owners and admins can open **Review AI prices** from the photo-submission queue.
Choose a reception period to compare saved estimates with original accepted
prices and later sales, or download the same snapshot as a cohort JSON file.
The page makes no AI calls and changes no prices.

This read covers only photo submissions linked to physically accepted items.
It uses the saved assessment, its original market/currency and the acceptance
policy's currency. Missing assessments and mismatched markets/currencies are
counted separately. Missing price estimates and unsold goods remain in the
eligible cohort. Estimates after either outcome are excluded from comparison.
The latest completed sale is used; a return excludes that sale from accuracy.
Unreceived proposals, declined goods and other intake methods are outside this
cohort, so this is not a representative sample of every store item by default.

The reception window uses Stockholm calendar dates, is limited to 366 days and
refuses more than 5,000 items instead of silently truncating them. Market and
currency are shown explicitly. The download includes internal item IDs, dates
and prices, but no names, descriptions or photos; keep it private. These IDs
are pseudonymous references, not irreversible anonymization. The accepted-price
comparison also covers seller-set prices confirmed by staff and is not an
independent valuation. Pilot verification with real garments remains necessary.

Run `npm run pricing:evaluate -- private/pricing-cohort.json` with an explicitly
prepared cohort (maximum 4 MB). The tool reads only that local file, makes no AI
or network calls, and prints aggregate metrics without item identifiers.
Keep real observations out of version control. Example input with synthetic data:

```json
{
  "version": 1,
  "marketCountry": "SE",
  "currency": "SEK",
  "observations": [
    {
      "itemId": "10000000-0000-4000-8000-000000000001",
      "currency": "SEK",
      "prediction": {
        "at": "2026-09-01T10:00:00Z",
        "lowOre": 15000,
        "highOre": 25000,
        "basis": "model_estimate"
      },
      "staffDecision": { "at": "2026-09-02T10:00:00Z", "priceOre": 20000 },
      "sale": {
        "at": "2026-09-03T10:00:00Z",
        "priceOre": 16000,
        "returned": false
      }
    }
  ]
}
```

Prediction, staff decision and sale may each be `null`. Keep missing estimates
and unsold goods in the cohort; neither counts as a successful prediction.
Use the original saved estimate, before the staff decision or sale, never a
retrospective rerun. Supported evidence groups are `store_sales`, `web`,
`model_estimate` and `mixed`. Select one market/currency per cohort and include
representative goods rather than only successful sales.

The report separates staff-price agreement from completed-sale accuracy and
excludes returned sales. Error and bias compare the range midpoint to each
outcome; range coverage is reported alongside range width to avoid rewarding
overly broad intervals. Percentages include sample counts; absent comparisons
return `null`, not zero error. Results describe this cohort only: they do not
prove general accuracy or an independent market value, and can be influenced
by staff using the suggestion, markdowns and which goods have sold so far.
