# Shared OpenAI spending controls

Apply migration 20261222150000 and provision the existing server verifier
for each environment before enabling the limit. Set KOMISIO_HOST_AI_MONTHLY_USD
to a positive integer in server settings. All instances sharing the database
must have the same limit and run the metered release. An unset value preserves
the existing self-hosted behavior.

The extra limit applies to the app's OpenAI requests funded by the configured
host reception, price guide and embedding keys. Independently funded store
keys and standalone offline experiments are outside this meter. Store credits,
their SEK cap and ordinary assistance policy checks still apply. The limit
does not configure an OpenAI organization, hosting budget or payment method.
Account separately for earlier traffic and other systems using these keys.
When enabling mid-month an operator may insert a single opening reserve in
komisio_private.host_ai_spend for that UTC month. Do not copy previous usage
again on redeploy.

Every request reserves a conservative amount before provider transport.
The server-only RPC checks the seller AI capability and serializes
reservations with a transaction advisory lock. No prompts, API keys or
identities are included in the monthly ledger. Reserved and settled amounts
are integer nanodollars. Sum coalesce(charged_nano,reserved_nano) by month_utc.
The reservation belongs to the UTC month when the request starts. Definite
rejections can release a reservation. Uncertain failures retain the full
reservation. The ceiling may therefore stop a request slightly early.

The estimates use standard list rates, ignoring cache discounts. Review
[GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini),
[text-embedding-3-small](https://developers.openai.com/api/docs/models/text-embedding-3-small)
and [tool prices](https://developers.openai.com/api/docs/pricing/) before
changing models or rates. Web search is charged at the maximum allowed tool
count. The meter refuses unknown models on capped accounts. Reconcile estimates
against actual provider billing.

## Managed vector worker

For approved stores only, add the exact IDs to KOMISIO_SIMILAR_TENANTS.
Set KOMISIO_SIMILAR_SHARED_AI=true with the monthly cap, the hosted OpenAI
provider and its existing reception key. This opts into sending approved
product text to that account. The separate search keys, if configured, still
take precedence for interactive queries. Avoid mixing embedding providers
or model versions within one index.

The managed mode requires a scheduled text sweep in the database, separate
from the external worker described in [Similar items](SIMILAR-ITEMS.md).
Assign the text sweep's database identity as worker and call similar_page
with embed=false. Set hosted_vectors on that store's similar_stores row and
choose daily_inputs and daily_guides explicitly. The vector job shares the
daily embedding input quota with interactive searches. It never authenticates
as a database owner. The cron route checks CRON_SECRET and leases at most 24
descriptions per page. Pending failures wait one hour before reprocessing.
It verifies the current description at both lease and save, and never
returns descriptions in its HTTP response. Monitor the job, missing vectors
and monthly reservations. Disable hosted_vectors and set both allowances
to zero to stop the pilot's extra spend without affecting regular intake.
