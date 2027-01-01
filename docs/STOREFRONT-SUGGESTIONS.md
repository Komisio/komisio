# Optional storefront suggestions

An owner or admin can request a draft from one to three chosen product photos.
This is available only in the [storefront editor](STOREFRONT-DRAFTS.md).
Manual editing works without AI, credentials or credits.

## Review a proposal

Save any edits. Choose the listing language and open photo suggestions.
Select only photos of the product. Avoid people, documents, addresses and
identifying labels. Choose any saved public brand, size, material or
condition to include. Check inherited wording in the target language.
No fields or images are selected by default.

Generating a proposal sends resized, oriented JPEG copies of the selected
photos to OpenAI. Metadata is removed. Visible pixels are not redacted.
The request uses the configured model, a fixed prompt, no tools and
`store: false`. Check the provider's data terms before activation.
Komisio does not send seller data, store or item identifiers, file paths,
internal notes, prices, existing text or the selected fact values.

The model can return only a category, colour and pattern for each photo.
An unknown or disagreement excludes the attribute and flags it for review.
Check the photos even when they agree. Komisio combines the observations
with the selected facts locally. It never authenticates goods, estimates
a price or infers material. To supply missing material, enter it manually,
save, then select that field in a new request. Otherwise explicitly omit
material from the suggestion. Omitting it leaves any saved field intact.

Review each proposed field. Existing and explicitly cleared fields start
unchecked. Choose the fields to transfer, then edit the resulting unsaved
text and save it separately. Changing the selection, language or draft
discards the review. Komisio rechecks the request against the store,
operator activation, policy, account, item, draft and photo revision
before showing and transferring results. Approval applies only to this
transfer. No standing permission, export or publish action is created.

## Activation and pause

Hosted and self-hosted operators follow the same steps.

1. Apply the storefront migrations through `20270101123000` and install
   the matching app. Verify manual editing first. Suggestions default to off.
2. Use the existing reception provider switch `KOMISIO_RECEPTION_AI_PROVIDER`
   set to `openai`, a compatible vision model and the existing store key or
   host reception key and model. Provision the existing seller AI server
   verifier with `KOMISIO_SELLER_AI_SERVER_KEY` in the same environment.
   Keep the verifier on the server. Review [host spending](HOST-AI-SPEND.md).
   The store's current policy must explicitly enable assistance.
3. In a trusted operator session, bind the intended store and set the flag.
   Verify that exactly one existing grant was updated. Reload the item.

```sql
update komisio_private.storefront_pilots
set suggestions = true where tenant_id = :tenant;
```

To pause or roll back, set the flag to false and reload. This invalidates
open reviews and stale draft writers. Preserve history and receipts.
A request already sent may finish and incur cost. Disable before rolling
back the app. Re-enable explicitly after resolving the underlying problem.

## Cost and recovery

Each new generation uses the existing single-item hold and token rates
when host credits apply. Included and purchased balances, the monthly
credit ceiling and the configured shared host limit apply. A store's own
key is billed by its provider. No credit purchase is initiated. Allow
20 seconds between attempts and at most 10 per store in a rolling 24 hours.
The shared monthly assistance quota counts each reserved attempt once,
including failed calls and own-key runs. Missing consent in an older policy
does not enable suggestions. Publish an explicit preference. Changing the
store key invalidates pending reviews. Review, transfer and manual save do
not make further provider calls.

A request ID can fund at most one call. The private attempt and receipt
record the selection keys, photo IDs, revisions, actor, policy, model,
funding mode and outcome. They contain no photo bytes or generated copy.
Only the manually saved draft enters version history. A lost reply cannot
reconstruct a proposal. Check usage before explicitly generating again.
A new attempt may cost credits.

Reported usage is settled even if the answer is invalid. With no usage
reported, the store hold is released on a recorded failure. The separate
host meter conservatively retains uncertain costs. If settlement itself
fails, reconcile the outstanding `storefront:` reference against usage
before retrying. Keep the evidence and use the established adjustment
process. Do not edit the ledger or automatically resend requests.

## Verification

Use synthetic photos, two stores and a controlled provider. Exercise
disabled assistance, operator pause, missing credits, own-key use,
duplicate clicks, unknown attributes, conflicting colours, changed
selections and simultaneous edits. Confirm that existing data survives
a failed request and that only approved fields transfer. Before a pilot,
check the configured model on representative non-sensitive pictures,
review language quality and cost, and check interaction on physical devices.
