# Reviewed Shopify listing fields

For optional review and publishing across items, see the [publishing queue](SHOPIFY-LISTING-QUEUE.md).

Use this optional action for the main language of one existing, active
product. It operates independently of inventory, price, publication,
media and order jobs. It does not create products, change availability,
translate copy, publish a draft or send background updates.

## Compare and decide

An owner or admin saves a [storefront draft](STOREFRONT-DRAFTS.md),
opens the configured language and selects **Read from Shopify**. The first
comparison treats pre-existing values as externally owned. Later comparisons
use the last confirmed remote and local values for each field. A warning
distinguishes simultaneous edits from a remote-only difference.

Nothing is selected automatically. Choose **Keep in Shopify** to acknowledge
the existing value without changing the saved draft. The difference remains
visible. Choose **Use from Komisio** to replace that one field. Leave other
rows unselected. Review the exact output, then confirm. An accepted difference
may be selected again. If the source changes, reload and compare again.

| Draft field | Shopify handling |
| --- | --- |
| Title | Replace only the product title |
| Brand | Replace only the vendor |
| Description | Show current HTML as inert text. Replace the selected field with escaped plain text, one paragraph per line |
| SEO title or description | Shopify replaces the pair. Change the selected value and preserve its sibling from the verified read. Check both afterwards |
| Tags | Add missing tags only, ignoring case for existing tags. Never replace or delete the remote tag list |
| Size, material, condition | Set only the matching single-line product metafield in the `komisio` namespace with the `listing_` prefix. Require a matching digest or verified absence. A different type is read-only |

Untranslated, inherited and explicitly cleared fields do not delete remote
data. Add explicit values in the configured language to propose changes.
No arbitrary attributes, variant options, translations or image labels are
mapped. Do not select description replacement if manual rich text must remain.

## Operator controls

Hosted and self-hosted installations use the same procedure. Install the
matching application and migrations through `20270101142500`. Verify the
[reviewed Shopify connection](SHOPIFY-ADAPTER.md) and the existing draft
editor. A completed reviewed export must match the store, shop, product,
publication marker, single variant and SKU. Legacy, missing or ambiguous
links are excluded. Use a connection with product write access. No new
inventory or media grant is required for this operation.

Using a trusted operator session, bind the store and the confirmed primary
language. Check exactly one grant was changed. No store is enrolled by
default. Reload open editors after any change.

```sql
update komisio_private.storefront_pilots
set listing_language = :language where tenant_id = :tenant;
```

Set `listing_language` to null to disable this action or before rolling back
the application. Manual editing remains available. A failed final read before dispatch or a definitive atomic attribute rejection
can be followed by a fresh comparison. Keep receipts and version
history. The integration pause also blocks listing dispatch. An operation
already in flight may finish after a pause.

## Conflicts and recovery

Komisio binds a review to the actor, active store, connection and control
revision, product, activation, saved language, draft and gallery revisions,
observed Shopify data and journal step. Each mutation requires a new step
under the tenant lock. An overlapping Komisio writer cannot claim that step.
The server rereads the product immediately before sending a sparse change,
then checks the resulting value and stops on other observed changes. Tags
are compared as complete sorted lists. A response alone never confirms a
write. The journal stores sealed per-field fingerprints and pending intent.

Shopify supports conditional metafield updates. The primary product fields
have no equivalent atomic precondition in the selected API. A Shopify admin
edit between the last read and mutation can still race. Coordinate manual
editing during confirmation. Review actual HTML normalization and paired SEO
updates in a development shop before enabling the pilot.

After an interrupted update, compare again. A matching read-back recovers
the write without resending it. Previously verified fields remain recorded.
Any remaining choices require a new confirmation. If the value differs from
a pending intent, pause the connection, drain requests, inspect the product
and reconcile the affected fields. Follow the operator reconciliation and
resume procedure in the adapter guide. A fresh comparison can then abandon
an unmatched intent. Never force a retry, delete evidence or recreate a
missing product automatically.

## Checks

Use two isolated stores and a synthetic product. Exercise both stale and
simultaneous editors, manual removal, mismatched links, tag additions,
incompatible attribute types, interrupted responses and recovery. Confirm
that untouched HTML, custom fields, photos, price, publication and stock
are unchanged. Check desktop and phone interaction with a long description.
Before activation, test the actual provider responses, permissions and
display on physical devices with an approved development account.
