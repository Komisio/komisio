# Two-store release regression

Run this check when changing stock, integrations, authorization or financial
commands. For each confirmed defect, add a failing regression case using
synthetic data before the fix. Record the expected amounts and the permitted
role. Keep the case in the automated suite after the fix.

## Run locally

Follow [self-hosting setup](SELF-HOSTING.md) to create a disposable local
Supabase environment with a test inbox. Do not point these tests at a hosted
database or a real mail transport. The concurrency runner creates and drops
its own database on the local server. The browser test uses two synthetic
accounts in the local test database.

Stop any previously started app server so Playwright can start one with
the test settings. Set `KOMISIO_INTAKE_ENABLED=true` in the test shell
before building or running the browser test. The local configuration helper
only writes public settings. In PowerShell, use
`$env:KOMISIO_INTAKE_ENABLED = 'true'`. The shell example below uses POSIX syntax.

```sh
export KOMISIO_INTAKE_ENABLED=true
npm run test:concurrency
npm test -- tests/unit/disabled-intake.test.ts
npm run test:e2e -- tests/e2e/two-store-isolation.spec.ts
```

With `CI=1` build the app before the browser test. The existing Platform checks
workflow runs the concurrency, unit and browser suites on pushes to `main`.
The approved-issue check on a pull request does not execute these tests. Run
them locally before merge. A failed platform check holds the staging migration.
Keep the failing revision out of production, reproduce with the same commands,
fix the defect and rerun the suites. Never replay a real sale to diagnose it.

## Evidence to check

- Before the first 2027 registration-notice migration, seed two stores and
  export a sale for 32,505 öre in the second. Apply all subsequent migrations.
  Check the original sale, lines, credits and export against their snapshots.
  Keep this boundary fixed so future migrations run over the same records.
- In the first store, disconnect before commit. Repeat the request and race
  a second checkout against the same stock. The test observes the database
  lock. Only one sale can commit. Retry after a lost response using both the
  request ID and the external reference shared by both stores.
- The first sale totals 62,510 öre. Its two seller credits total 25,004 öre.
  A later return of 12,505 öre appends a reversal of 5,002 öre. Paying the
  remaining 20,002 öre once leaves zero available and reserved. The balanced
  sale-day export and original credit entries stay unchanged. These are
  fixture values under the existing policy, not proposed accounting rules.
- Read-only staff can read their own store and cannot request a payout.
  A day-close worker needs an active grant for that store, cannot read the
  seller balance and loses access on revocation. With intake disabled, read,
  write and scheduled routes remain closed even with mail settings present.
- The browser switches an owner to a second store as a read-only member.
  A stale store selection and a mismatched sale must fail. Only the second
  owner can record that refund. Repeating it creates one correction.

The suite runs locally without hosted feature activation. It makes no live
POS, mail, payment or accounting-provider calls. Pausing an integration and
recovering its real queue remain separate operator procedures. Physical
checkout, device refunds and specialist approval of new accounting rules
still require separate verification.
