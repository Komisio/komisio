# Integration health for operators

Use this read-only diagnostic when a store reports missing work or a worker
appears healthy despite a growing backlog. It reads committed journals in one
database snapshot. It makes no provider requests and starts no recovery work.

## Access and activation

Hosted and self-hosted installations use the same procedure. Apply the additive
migrations through `20270101201000` after the publishing queue migrations. Existing
application versions need no changes. Before the migration, the function is
unavailable. Afterwards it remains idle until called. No vendor, scheduler,
new environment variable or store enrollment is required.

Use a trusted database operator session with the existing migration owner's
permissions. The function uses caller privileges in a private schema. Store
sessions, anonymous users and the application service role have no execute
grant. Do not grant access to application roles or put operator credentials in
a dashboard or collector.

Verify the authorized store privately. Bind its UUID as `$1` in a short,
read-only transaction using a parameterized database client. An unknown or
null store fails. There is no all-store query. Set a local statement timeout
appropriate for the installation. The query reads the selected store's history,
so measure the cost before polling a large installation.

```sql
select * from komisio_private.integration_health($1::uuid);
```

For a missing-order investigation, independently obtain one page of expected
order IDs from the correct Shopify installation and period. Bind a flat array
of 1–50 Shopify order GIDs as `$2`. Keep both inputs out of query history, logs,
traces and tickets. Never interpolate them into SQL or pass a provider payload.
Use only when the database client and server are configured to keep parameters
private, including on errors.

```sql
select * from komisio_private.integration_health($1::uuid, $2::text[]);
```

Only fixed labels, timestamps and counts leave the query. Keep even aggregates
restricted to authorized operators. Do not attach query inputs or results to
public issues.

## Reading the result

Every call returns six rows, including streams with no history. A row by itself
does not indicate a configured connection. Use UTC for comparisons.

| Column                               | Meaning                                                                                                                                                                      |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `integration`, `stream`              | Fixed provider and unit of work, independent of store settings.                                                                                                              |
| `last_pull_at`                       | Most recent committed Shopify order page (also carries refunds) or Zettle live pull page, including empty pages. Null for other streams or no such evidence.                 |
| `last_success_at`                    | Latest recorded successful business outcome, even if a later exception exists. Null until observed.                                                                          |
| `oldest_pending_at`, `pending_count` | Oldest local start and number of unfinished units, including holds. Time is null when none remain.                                                                           |
| `retry_count`                        | Cumulative recorded retries or retry requests as defined below. Compare changes between observations. Identical replays without new evidence do not increase it.             |
| `unresolved_count`                   | Subset of pending work with a recorded exception or expired publishing claim. Do not add it to pending.                                                                      |
| `unverified_count`                   | Current listing states that need server-side receipt verification. Can overlap pending. Zero on other streams.                                                               |
| `missing_count`                      | Distinct expected Shopify orders absent from this store. Null without a sample and for every other stream. Missing orders have no local start and are separate from pending. |

### What counts

- **Shopify orders** use the latest outcome per order. A sale is success.
  An order without an outcome waits from local intake. A hold (including
  excluded test or channel orders) or latest error needs review. Later
  change notices reopen a completed sale at the first notice, and are excluded
  from attempt totals. Replaying the original stored order cannot prove the
  provider change was handled. Keep those notices visible for manual review.
- **Shopify refunds** use the latest outcome per refund line. A recorded
  return is success. A missing outcome waits from receipt, a failed one
  needs review. A refund without lines contributes one exception.
- **Shopify listings** use the last queue state per item. A new approval
  starts the wait. Done or cancelled ends that wait. Approved, retry and
  done states count as unverified. Only the server can check their sealed
  evidence, so listing success time is always null. Verify them in the
  [publishing queue](SHOPIFY-LISTING-QUEUE.md) before drawing conclusions.
  Count explicit retry requests. Held items and claims running for over
  ten minutes require review. Approvals can wait for a person.
- **Zettle receipts** use the latest outcome per import. A recorded sale or
  return completes the receipt. An error or blocked import without an outcome
  needs review. Pull time excludes fixture-only sync runs.
- **Fortnox and e-conomic vouchers** count one export from its first send.
  Delivery or confirmed reconciliation resolves it. A pending send waits.
  Only failed sends with no later resolution or pending attempt count as
  exceptions. A confirmed replacement can retire covered preflight failures.
  With an active automation grant, Fortnox also counts eligible unsent
  exports from today's scheduled cutoff, including a stalled run's frozen
  cutoff. The first send replaces this wait. This is a daily snapshot,
  not a history of missed schedules. Check earlier runs before today's cutoff.
  Unattempted manual exports have no send evidence.

For orders, refund lines, receipts and vouchers, attempts after the first
per unit count as retries. This is a history of persisted evidence. Transport
retries, disabled workers and integrations without these journals are outside
its coverage. A successful page alone cannot establish that all events arrived,
that a cursor advanced or that provider and local values agree.

## Diagnosis and recovery

1. **Empty healthy queue.** Check the configured cadence and connection.
   A recent page with zero pending, zero exceptions, no unverified work and no known gap is
   consistent with an idle store. A null pull time means no pull evidence.
2. **Stalled worker.** Compare two readings across an expected run. An old
   pull or aging pending work despite fresh pages warrants inspection. Check
   pauses, grants, worker runs and provider limits. Verify manual publishing
   approvals separately. A rising retry total alone does not prove a stall.
3. **Missed event.** A positive sample gap means at least one expected order
   is absent locally. Verify scope, provider state and the pull window. A
   zero gap only confirms presence for the sample. It cannot verify later
   changes or refunds. Never reset a cursor to force delivery.
4. **Successful replay.** After a supported, authorized replay, repeat the
   same sample. Check the gap, pending age, unresolved count and success
   time together. Verify the exact sale or return once in the store's
   authorized records. Counts can change for unrelated work during recovery.

To pause diagnostics or roll back the reader, stop calling it and retain the
migration and history. For a suspected duplicate or uncertain write, pause the
affected integration separately and let in-flight requests finish. Compare
provider evidence before resuming. Never resend an uncertain voucher based
on these counts. Follow the [Shopify controls](SHOPIFY-ADAPTER.md),
[publishing recovery](SHOPIFY-LISTING-QUEUE.md), [Zettle pull guide](ZETTLE-LIVE-PULL.md)
and [Fortnox confirmation steps](FORTNOX-CONNECTION.md). Escalate unresolved
financial differences for accounting review.

Run `npm run test:db` on a disposable local installation. The synthetic health
and provider tests cover isolated stores, denied callers, a stalled worker,
an empty page, missed delivery, replay and confirmed sends. Physical POS
behavior, live provider completeness and production alert thresholds still
require separate verification.
