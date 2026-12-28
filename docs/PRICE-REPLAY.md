# Historical price replay

Compare the intake guide with later selling prices in **one store and one
currency**. This retrospective simulation answers two questions. How often
could the guide offer a price at intake? On the same sold items, how much
does each step change the error? The separate [saved-estimate audit](PRICE-EVIDENCE.md)
measures forecasts recorded at the time. Its download lacks the product text
and registration times required for replay.

## Start locally

Use Node.js and the project dependencies, plus a local PostgreSQL instance
with pg_trgm and vector installed in the extensions schema. Set TEST_DATABASE_URL
in a private environment to the local test database URL. The default uses
127.0.0.1 port 54322. The CLI accepts only loopback hosts without URL query
parameters. It builds a temporary ranking table in a rolled-back transaction.
It does not modify any business records, write an index or save item reports.

```sh
npm run pricing:replay -- --demo
npm run test:price-replay
```

The demo uses seven synthetic targets, with text ranking only. The integration
test requires the local Komisio migrations. It creates fixtures inside a
transaction, checks the original descriptions after an edit and exercises
both AI clients using simulated responses. Neither command makes paid calls.

## Evaluate a store

Choose an interval of **intake dates** before seeing results. Leave time after
it for stock to sell and returns to be recorded. Include goods with no sale,
limited descriptions and no good matches. Use an approved, isolated local
copy of a single store's history. Keep it private. Do not point the command
at a production service. Use an account authorized for the snapshot read.

```sh
npm run pricing:replay -- --snapshot STORE_UUID 2026-07-01T00:00:00Z 2026-10-01T00:00:00Z
```

Replace STORE_UUID and dates. The start is inclusive and the end exclusive.
Use absolute ISO timestamps including a UTC offset. The query in
`scripts/price-replay-cohort.sql` expects the Komisio schema and access to
the private currency and frozen review attribute readers. No new grants
or production migrations are required. The snapshot uses the current query
time as the outcome cutoff. With a historical backup the effective follow-up
ends at the backup. Only use complete, consistent copies.

The snapshot includes items accepted from a reception review and joins the
exact original revision. Fields are brand, category, description, size, color,
material and condition. Later corrections, current catalogue labels, seller
details, purchase notes and photos are excluded. This approximates the intake
query. A staff member can edit search terms and the live index can use updated
descriptions and item types. Purchases, inspection drafts and other intake
sources are outside this comparison.

Alternatively use a reviewed file with `npm run pricing:replay -- private/replay.json`.
Keep it outside version control, in UTF-8, at most 8 MB. See
`scripts/replay-fixture.mjs` for executable examples. Use a single store and
currency per file with fields version (1), storeId (UUID), currency, from, to,
asOf and items. Each item needs a unique UUID id, acceptedAt, title (clean
original intake description or null), acceptedOre (original price or null)
and sales (possibly empty). Include the earlier history needed to cover
365 days of sales before the first target. Supply only completed sales in
that currency. For each sale provide soldAt, recordedAt, returnedAt (the
time the return was **recorded**, or null) and ore. Prices are positive
integers in minor units. Use ISO timestamps with offsets. Included items
must be accepted before to. The tool rejects more than 5,000 items including
history, duplicate IDs and invalid timelines. Use a shorter window if needed.

## Information available at intake

- Each target is excluded from its own evidence. The target's original
  price and outcome never enter retrieval or selection.
- A comparison needs a sale in the previous 365 days. Both occurrence and
  recording must strictly precede intake. A return recorded by that instant
  removes the sale. A later return cannot change earlier evidence. Resales
  contribute at most one eligible sale per item. Times use millisecond precision.
- The guide ranks up to six matches with the lexical thresholds and optional
  cosine scoring of similar_reception_sales. A median needs at least three
  distinct qualifying sales. This simulates a fully populated index for
  eligible descriptions, without indexing delays or provider quota fallbacks.
- Scoring uses the latest eligible unreturned sale before asOf. Items with
  no recorded sale or only returned sales count toward coverage and never
  count as zero-error observations. Operations recorded after the backup
  remain unknown.

## Optional paid comparison

The default run computes accepted and text only. It also reports
preflight.uniqueDescriptions and preflight.targetsWithText for budgeting.
The demo rejects external inference. For a separately approved experiment,
review all input text for personal information and use a dedicated OpenAI
project budget and KOMISIO_REPLAY_KEY in a private environment. Contact-pattern
checks are incomplete. Do not put keys in command arguments or files.

Append `--openai MAX_INPUTS MAX_GUIDES` to a file or snapshot run only when
the operator approves sending the descriptions. The first cap is 1–5,000
unique descriptions, the second is 0–500 target calls. Set the second to zero
to measure retrieval alone. When the second is positive, it must cover all
targets with descriptions. If either cap would be exceeded the run stops
before any paid call. There are no automatic retries. A run can incur cost
before a later error. These independent experiment caps count calls or
inputs and do not consume the live pilot allowance. Each rerun can incur cost.

The embedding step uses text-embedding-3-small, 512 dimensions, once per
distinct description. The optional selector uses GPT-5.4-mini on the same
hybrid matches, with numbered descriptions only. The existing guide validates
the selection and computes the median locally. Usage reports embedding
inputs and tokens, selector attempts, reported input/output tokens and calls
missing usage. Check actual provider billing for costs. Deduplication means
this batch cost differs from day-to-day intake.

## Read the report

- accepted is the recorded starting price. text is lexical retrieval plus
  the median. hybrid adds vector retrieval. selected uses the same hybrid
  list followed by the generative selector. Disabled methods report null.
  Selection abstentions and failures stay separate. Provider errors never
  earn credit for a fallback median. A selector failure sets a nonzero exit.
- coveragePct uses every target. soldCoveragePct uses only scorable outcomes.
  Check scored alongside medianAbsoluteErrorOre and meanAbsoluteErrorOre.
  Positive medianSignedErrorOre indicates overestimation. within20Pct is
  the percentage of scored suggestions within 20 percent of the selling
  price. rangeHitPct uses the observed min–max range. Monetary errors are
  rounded to minor units. No observations give null, never perfect accuracy.
- paired.selectedVsHybrid compares only sales where both methods answered.
  Positive meanReductionOre means the selector reduced mean absolute error
  on those items. Also check improved, tied, worse, lost coverage and cost.
  A selector that declines harder goods can look better on its own subset.
- Validate a second, later period before drawing conclusions. Sale prices
  depend on the accepted price, markdowns and customer demand. Lower error
  does not establish a revenue increase or an independent market value.
