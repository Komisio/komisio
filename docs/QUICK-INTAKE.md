# Quick reception

The default way to take in a garment is one
screen, not a sequence of pages. The store's policy carries an intake
profile; the quick profile is the default for new stores and for stores
that have not chosen.

## Profiles (policy key `intakeProfile`)

| Profile    | What the staff does                                                                                     | What the seller does                                       |
| ---------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `quick`    | Seller, photo, facts (assistant fills them when configured), price, "Save and next"                     | Nothing per garment; the signed agreement covers the terms |
| `standard` | As quick; the item is held until the seller approves the price (planned: the review link is sent after) | Approves the price through the personal link               |
| `full`     | The step-by-step reception with source revisions, review versions, personal link, custody, acceptance   | Approves each review in the app                            |

Absent means `quick`. `standard` is accepted by the policy today and
behaves as `quick` until the follow-up that holds the item for approval;
`full` refuses the quick screen (`INTAKE_PROFILE_FULL`).

## Comparable items

When enabled, staff can request similar items using visible product attributes
or a typed search phrase. Results distinguish final sales, current stock and
ended periods. Manual entry, saving and label printing never depend on the
index or model. See [similar items](SIMILAR-ITEMS.md).

## Pricing during photo processing

Staff can type a price before or during upload and analysis. The first manual
edit takes precedence for the current item, including clearing the field.
Only an untouched field can receive a price proposal. Saving still waits
for the photo and assistance phases and for the normal validation checks.
Starting the next item clears both the staff entry and the proposed price.

## What one click does (migration `20260916360000`, `quick_receive`)

One database transaction chains the existing engine steps for the session:

1. `save_reception_sources`: a new source revision with the staff's
   price evidence appended to whatever was saved (the photo, when taken).
2. `publish_reception_review`: the facts as observed metadata citing the
   photo (or the price evidence when there is none), the price in major
   units, the store's current agreement, valid one day.
3. `receive_garment`: custody by staff receipt.
4. `accept_item`: commercial acceptance at the price, under the seller's
   effective terms.

Every step keeps its own rules: the agreement rule of the policy
(`AGREEMENT_REQUIRED` when the seller has not signed the current version;
the screen links to the seller page to record it), `SELLER_APPROVAL_REQUIRED`
when the policy says the seller approves each price, one item per session,
the store's currency. All row ids derive from the request id, so a retried
request returns the same item and writes nothing new. Nothing is bypassed;
the reception history, versions and audit rows are the same as in the full
flow, which is why the quick screen can be turned off per store.

The label: when a printer is chosen (remembered per browser), the item
label is queued through the ordinary print route right after acceptance.
The assistant: with a photo and a configured provider the facts and the
price are proposed the same way as in the full reception (same quota, same
audit); without a provider the screen says so and the staff fills them in.

## Surface

`/intake/quick` (owner, admin, staff), linked from the top of the receiving
page. Seller search, camera input, facts, price and printer share one form.
"Save and next" prepares the next item after confirmed acceptance, accepted-price
evidence and any requested label queue confirmation. It keeps the seller, item
type and printer, clears item-specific fields and the photo, and shows a compact
saved-item summary with its reference, seller, accepted price and item link.
"Save item" instead opens the full confirmation with an explicit "Next item".
Both actions use the same engine operation. The continuation choice is frozen
with an uncertain request; retrying cannot change its purpose or create a second
item. Missing accepted-price evidence and unresolved label queue responses stay
on the full confirmation/recovery view. A queued label is not proof of printing.

Fine-pointer devices focus seller search on arrival and the description after
seller selection or the next item (price when the description is hidden).
Explicit section or item links keep their
destination instead of moving arrival focus to an unrelated editor. Touch devices
show a translated "Scan / type" button; initial loading does not open the keyboard.
"Save item" focuses the confirmation heading before staff explicitly choose
the next item. "Save and next" restores entry focus directly and announces the
saved-item summary. Next-item focus also works on touch if the field was already
used. The shared
`useScanFocus` helper also serves label lookup, receiving, manual sales and stocktake;
it does not capture global keystrokes or add or sell items automatically.

## Verification

`supabase/tests/0106_quick_intake.test.sql` (profile validation, agreement
rule, seller binding, fact whitelist, revision check, the item and its
provenance, replay, photo citation, full profile refusal, per-item approval
still binding, readonly refused) and `tests/e2e/quick-intake.spec.ts` (a
garment without a photo to an accepted item and the next-garment reset).
`tests/e2e/scan-focus.spec.ts` covers fine-pointer and touch focus, scan loops,
preserved navigation, tab keyboard behavior and delayed-response focus guards.
`tests/e2e/quick-save-next.spec.ts` covers consecutive quick/bag items, photo reset,
fresh request identities, retained printer, saved summaries, missing-price and
print-queue recovery, lost replies and focus with a hidden description.

## Not in this slice

The navigation rework (five work areas), the `standard` hold-for-approval
behaviour, and label sizes per label kind (next slices).
