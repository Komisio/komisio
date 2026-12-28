# Similar items at quick reception

This opt-in pilot is available in quick reception and the bag item form.
It is independent of public Scan and seller apps. It never writes an item,
sets a price, triggers a label, or requires the employee to wait before saving.
Open **Similar items in this store** under the price field. Edit the search
terms if needed. Enter runs a local text query. **Find similar** also requests
an embedding if enabled. No request fires as the employee types or takes a photo.
Selecting a match opens that item in a new tab without discarding the draft.

## Retrieval and evidence

- Build the local index from current approved item fields only. Exclude photos,
  supplier notes, internal notes, seller details, financial data, and correction
  reasons. Only reception descriptions are eligible. Text filters skip likely
  links and contact details but cannot reliably detect personal information in
  arbitrary descriptions. Review the store's product data before enabling any
  external processing. Use product descriptions only.
- Each pass scans by tenant and item UUID in pages of 24. It reuses unchanged
  embeddings, removes empty documents, and invalidates changed ones. A stale
  completion cannot replace newer text. Results are checked against the current
  description. No background job runs inside the acceptance transaction.
- Text mode uses substrings and trigram similarity. Hybrid mode also considers
  exact cosine similarity with OpenAI text-embedding-3-small, 512 dimensions.
  This is an exact scan of one store, with heuristic candidate thresholds.
  Measure latency at the intended volume before widening the pilot. Changing
  model, dimensions or normalization requires a new index and re-embedding.
- Up to six matches show the initial price and any completed, unreturned sale
  in the store currency. Days count from acceptance to sale, period end or now.
  An ended period is distinct from active stock. A return removes its sale from
  consideration. This is a sample of similar items, not a sell-through rate,
  valuation or forecast. Text and hybrid search use no generative model.
  The separate [price guide](STORE-INSIGHTS.md) searches only sales from the
  last 365 days and can ask a model to select comparable descriptions when
  enabled. Only an explicit employee action copies a price to the draft.

For a hosted setup using the shared monthly meter and scheduled vector
worker, see [Shared OpenAI spending controls](HOST-AI-SPEND.md).

## Local setup and controlled rollout

1. Apply migration 20261222090000 after the existing migrations. It expects
   pg_trgm and vector in the extensions schema. A fresh installation gets no
   enabled tenants and no paid allowance.
2. Provision a dedicated non-owner PostgreSQL login for the worker outside
   the web app, without inherited application roles or direct table grants.
   Grant only the following access in the database, replacing the example
   role and synthetic store UUID with the approved login and store.

```sql
grant usage on schema komisio_private to item_indexer;
grant execute on function komisio_private.similar_page(uuid,uuid,boolean),
  komisio_private.similar_finish(uuid,uuid,text,text) to item_indexer;
insert into komisio_private.similar_stores(tenant_id,worker,daily_inputs)
values ('00000000-0000-4000-8000-000000000001','item_indexer',0);
```

3. Set KOMISIO_SIMILAR_TENANTS on the server and worker to the exact approved
   store UUIDs separated by commas. Set KOMISIO_INDEX_TENANT to one of these
   and KOMISIO_INDEX_DATABASE_URL **only on the worker** using secret storage.
   Use a direct, encrypted session connection under the assigned login. The
   assignment checks session_user. Do not use a transaction pooler. The job
   uses a session advisory lock. No service-role key belongs in the web app.
4. With the development toolchain installed, run `npm run index:similar`
   to backfill locally searchable text. Repeat on a schedule or use
   `npm run index:similar -- --watch` for repeated sweeps, with 15 minutes
   between completed passes. The worker needs supervision outside Next.js.
   Account for full reads when sizing the interval. Do not enable both
   scheduling methods. The worker logs counts only.
5. Optional paid pilot only after explicit approval. Use a separately budgeted
   OpenAI project key in KOMISIO_EMBEDDING_KEY on server and worker, set
   KOMISIO_RECEPTION_AI_PROVIDER=openai and enable assistance in store policy.
   Set daily_inputs for that tenant to an agreed positive integer and run
   `npm run index:similar -- --embed --watch`. An atomic UTC daily ceiling
   covers both indexed documents and queries. One input is one string of at
   most 512 characters. Attempts are reserved before sending, including failed
   attempts. This limits count, not the exact invoice. No Scan or reception
   credits are charged. Use a provider budget too. If the ceiling is reached,
   the UI returns text-only matches. An initial backfill can use the entire
   day's allowance. A failed provider page is retried on a later sweep.
6. Disable paid requests by stopping the embedding worker and setting the
   tenant's daily_inputs and daily_guides to zero after the insights migration. Remove the tenant from the allowlist to
   hide the panel. Delete its similar_stores row to revoke the database search
   and remove the derived index. Business and sale records are unaffected.

## Validation

Run `npm run test:db` and `npm run test:similar` against an isolated local
Supabase database. The second test uses TEST_DATABASE_URL or the local
default port with local PostgreSQL authentication. It rolls back 27 synthetic
items, a restricted test role and a stubbed embedding pass. It never needs a
provider key. Unit tests cover provider response ordering, isolation and
fallback. These checks do not measure real model relevance.

For an approved pilot, pick 30 held-out searches spanning synonyms, exact
brands, sizes, sparse descriptions, languages and queries with no good match.
Have staff mark suitable comparables independently before showing either
ranking. Use identical input and the same store for both buttons. Record
whether a relevant match occurs in the first three, the number of irrelevant
hits, response time and fallback count. Exclude self-matches and report
fallbacks separately. Compare against text alone before considering generative
price guidance, image search or cross-store analysis.
