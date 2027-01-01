# Technical decisions

- 2027-01-01: #948 reports sealed publishing states separately as unverified. Only the server can verify their receipts. Include eligible scheduled Fortnox exports even if a run stopped before the first send.

- 2027-01-01: #948 limits health reads to the database operator and one store. Separate page commits from completed business work. Count missing Shopify orders only against an explicit private sample. Never infer completeness from a quiet queue or grant application access.

- 2027-01-01: #929 checks the queue and media approval in the transaction recording intent. Verify sealed status evidence before display. A stale row before dispatch holds only that item. Compare the displayed version and require a refresh when it changes.

- 2027-01-01: #929 verified that Shopify replaces both SEO fields. Preserve the unselected sibling from the last checked read and verify the pair after each edit.

- 2027-01-01: #929 queues only explicit field choices for one complete saved listing and verified gallery. The approving operator starts or resumes each batch. Recheck each item separately, preserve confirmed writes and hold changed or uncertain work for review. No automatic publishing.

- 2027-01-01: #928 refuses contradictory listing links and changed attribute types or revisions. Append intent only at dispatch. A rejected atomic attribute update needs a fresh review. Uncertain replies require typed read-back or reconciliation.

- 2027-01-01: #928 reviews a saved language against one proven Shopify listing. Choose fields explicitly. Append tags, compare managed attributes and escape description text. Journal each proposed write and acknowledge only exact read-back. Keep stock, price, publication and media separate.

- 2027-01-01: #927 requires published, explicit assistance permission and counts each listing attempt against the existing store quota, including own-key runs. Bind the provider configuration to the reservation and invalidate reviews after a key rotation.

- 2027-01-01: #927 sends only selected photo derivatives to the optional assistant. Combine bounded observations with approved public facts locally. Recheck the actor, activation, saved version and selection before a manual transfer. Use existing single-item credits once per request.

- 2027-01-01: #926 binds storefront saves to one activation, including the fallback language. A pause and restart invalidates old editors even when the item and gallery have not changed. Count text limits in Unicode code points.

- 2026-12-31: #926 keeps opt-in storefront drafts separate from item facts. Owners and admins save versioned language patches. Omission keeps the previous value, null suppresses fallback and explicit inheritance restores it. Only current item photos may receive alt text. No publication.

- 2026-12-31: #925 binds the first managed gallery to the media fingerprints at activation or a verified operator pin. Only a fresh review after explicit reconciliation can acknowledge intervening manual edits or abandon confirmed missing work.

- 2026-12-31: #925 edits published Shopify galleries only on explicit opt-in. Match verified media receipts and a fresh review. Keep a working cover until replacements are ready, preserve manual media and require exact confirmation per detached link. Never delete files or update stock or prices.

- 2026-12-31: #924 checks approval when recording intent at dispatch and verifies sealed completion before reporting success. Recover only known missing slots after reconciliation or a removed failed copy. Keep reviewed items off the legacy writer even after rollback.

- 2026-12-31: #924 creates new reviewed Shopify listings in draft. Journal each uncertain write and verify the exact SKU, selected media, cover and completed ordering before activation. Never adopt a listing by SKU alone or replenish stock on retry.

- 2026-12-31: #946 separates local previews, approvals and reviewed Shopify writes. Fence each store's dispatches by connection and operator event. A pause survives reconnect and requires reconciliation followed by explicit resume. Keep local trading available.

- 2026-12-31: #923 treats single-image records as candidates only. A trusted operator must verify the exact upload before adoption. POS-owned items and conflicting product histories invalidate approvals.

- 2026-12-31: #923 binds opt-in Shopify approvals to a store, shop, connection revision, item, gallery and product. Link web copies by recipe and digest. Only proven legacy links are managed. Require review for ambiguous history. Approval cannot publish or delete media.

- 2026-12-31: #922 limits the optional Shopify photo preview to enabled stores and their owners or admins outside support sessions. Only current photo IDs may be selected in this tab, scoped to the login, role, store and item. The draft cannot publish or change the gallery.

- 2026-12-29: #916 allows operators to supply trusted, server-only subscription notice templates with HTML, text and inline images. Default mail, recipients, consent, billing state, due dates and delivery keys remain unchanged.

- 2026-12-28: #908 keeps price entry available during photo processing. The store-day browser check waits for Save and next to become enabled before pressing Enter, preserving the guard against saving without a pending photo.

- 2026-12-28: #905 records expiry jobs without executing them in the disposable race database. Only the primary database can install pg_cron. Verify both active schedules there with pgTAP and preserve all deployed migrations.

- 2026-12-28: #903 reconciles the already released directory, Scan and store tools with the operator appearance. Preserve all ten migration versions, access checks, consent gates, limits and existing opt-ins. Newer intake work stays separate.

- 2026-12-22: Add an optional cross-feature USD ceiling for host-funded OpenAI calls. Reserve under a database lock before transport and retain the reservation if billing is uncertain. Managed indexing requires an explicit store opt-in and shares the daily input allowance. Preserve store credit and independently funded key behavior.

- 2026-12-22: Rank completed, unreturned sales from the last 365 days directly for price guidance. Mixed inventory search retains its existing scope. Only an explicit staff action copies a same-currency median into the draft, with one-step undo before a further edit. The normal submission path remains authoritative.

- 2026-12-22: Store intelligence is opt-in. Price evidence uses only actual non-returned sales in the same store. Generative assistance may select source numbers, never write money. Image search uses versioned CLIP vectors of current default photos. Stock forecasts are descriptive baselines. Only consenting owners can exchange thresholded market aggregates. No shared item, image, text or vector index.

- 2026-12-22: Use pgvector (extensions schema) for optional store-local text similarity. Use exact cosine search over the tenant subset and lexical matching initially. Measure recall and latency before adding an approximate index. The index is derived and rebuilt outside intake. Search never prices or accepts items. Provider use is separately opt-in and limited, with no transfer of sale, seller, photo, supplier or internal note fields.

This log records public engineering constraints. Product contracts are documented
in [ARCHITECTURE.md](ARCHITECTURE.md) and the relevant integration guides; database
tests specify their executable boundaries.

Describe proposed behavior and tradeoffs in the issue or PR before changing code.
Do not infer legal or financial rules from a prompt or an implementation detail.
Use a focused regression test for a changed invariant.

Each entry is one dated line of at most 300 characters. Deployment records,
business planning and installation-specific procedures do not belong here.

<!-- technical-decisions -->

- 2026-12-28: An operator may supply a trusted, versioned store appearance at build time. The default makes no requests and preserves existing styling. Only named static assets are installed. Identity, access, accounting and printed records remain independent of appearance.

- 2026-11-28: Store owners and admins may issue and revoke scoped keys for their store. New write grants execute directly through the engine, with issuer assurance, key attribution and replay protection. Existing review-only grants and pending requests retain their original terms.

- 2026-11-27: Store API keys expire after 90 days and carry explicit scopes for one store. Writes are replay-safe proposals. A different owner or admin approves through the existing engine. Sale and return evidence stays immutable. Swagger UI is served locally.

- 2026-11-26: Manual sale discounts apply per item to its current catalogue price, as a percentage or store-currency amount. Round the final price to the nearest minor unit, half up. Record the positive final price through the existing sale engine and apply the item's agreed terms.

- 2026-11-20: New central app requests require a seller amount of at least SEK 300 per item. The floor applies on submission, including legacy endpoints. Exact retries, existing items, staff counteroffers and ordinary store intake keep their existing terms.

- 2026-11-19: For new staff-assessed central items, confirm a private payout preference once and queue one payout at each item's purchase or guaranteed credit. The request pins the destination. Bank execution and paid status remain separate. No historical backfill.
- 2026-11-19: New central app submissions delegate the method to Komisio. After physical receipt, staff inspect each item and confirm purchase (default) or guaranteed consignment at the submitted amount. Existing purchase and guarantee evidence remains authoritative. Historic terms stand.
- 2026-11-19: Swedish central payout requests default to Swish or allow a saved bank account. Each request freezes the confirmed mobile number or bank version. Legacy bank requests keep their replay and review rules. Recording a request does not execute a transfer.

- 2026-11-19: Financial writes pass through the engine and database commands; UI, MCP and integrations share the same tenant and permission boundaries.
- 2026-11-19: Financial and legal facts remain immutable. Corrections append evidence; additive migrations preserve already-applied database history.
- 2026-11-19: Runtime authorization is enforced by RLS, grants, identity and tenant checks. Documentation and model prompts confer no access.
- 2026-11-19: Money uses decimal database arithmetic rounded to currency minor units; client floats are not authoritative financial calculations.
- 2026-11-19: Product code, tests and public documentation build independently of private working material. Optional local contributor guidance is ignored by Git.
- 2026-11-19: Central sellers select consignment or direct purchase before submission. A direct purchase needs item-level inspection after physical receipt. The purchase, ownership and full balance credit are atomic and replay-safe, separate from bank payment. Legacy submissions retain consignment.
- 2026-11-20: Central staff may offer a lower price once for 48 hours. Seller acceptance fixes the amount for purchase, guarantee and payout and starts shipping with the saved sender details. A rejection without a price remains final.
- 2026-11-20: Notify consenting central sellers once per device when a direct purchase or day-45 acquisition credits their item. Use the sale sound. Approval, shipping, payout and subsequent resale do not repeat the purchase notice.
- 2026-11-20: A verified central identity may read its explicitly owned central seller balance and save a Swish destination without confirming another email. A phone number never grants account access. Ordinary store identity checks and bank administration keep their existing requirements.
- 2026-11-20: Central purchase notifications confirm payout registration only when the item's credit is linked to an automatic payout that was requested, approved or paid. Other purchase notifications confirm the purchase alone.

- 2026-12-18: Retire hosted central app intake, including the approval queue and mobile access to test requests. Preserve financial evidence and exact retries in the engine. Ordinary store intake is independent.
- 2026-12-29: Show the first explicit VAT choice separately from automatic policy publication. Warn from frozen item context before sale. Keep the cart mounted during policy review, require confirmation again and retain engine validation and exact retries.
- 2026-12-29: Use confirmed store facts for the starting view. Keep optional setup available and queues visible when unknown. Guide answers suggest routes only and never publish terms.
- 2026-12-29: Keep a chosen seller within the active store and group optional intake fields behind a disclosure. Retain the expected fields, photo review, agreement checks, save modes and pending request identity.
- 2026-12-29: Resume explicitly open drop-offs from the dashboard. Read saved counts without claiming remaining physical quantities. A receipt records custody only and does not imply acceptance or completion.
- 2026-12-29: Rank local help by store tasks and localized terms. Keep search text in the browser, limit task links by role and distinguish published policy, seller terms and recorded sale facts.
- 2026-12-29: Hosted subscriptions require explicit operator enablement and owner opt-in. Use the later of three calendar months from store creation in Stockholm and 2027-02-01 in Stockholm. Enrolling stores never creates a charge. Preserve manual exceptions and closed stores.
- 2026-12-29: On hosted trial, grace or access expiry, stop new receipts and items at the database boundary. Existing stock sales, returns, payouts, exports and reads remain available. Self-hosting stays independent of hosted pricing.
- 2026-12-29: Show the first possible charge date and fixed local monthly price excluding tax to hosted owners. Notify owners at enrolment, a week before expiry, the day before and at expiry. Keep Stripe subscription events separate from credit purchases.
- 2026-12-29: Require a published country for hosted Checkout. Per store/month excluding VAT use SE 299 SEK, NO 299 NOK, DK 198 DKK, other EU 26 EUR, elsewhere 31 USD. Verify the Stripe price. Preserve remaining trial time and extend late signups to accommodate Stripe's minimum lead time.
- 2026-12-29: Remind subscribed owners once in the week before the first scheduled charge. Omit cancelled or ended subscriptions. Require provider confirmation that a returning customer has no open subscription before creating another Checkout.
- 2026-12-29: Accept restricted Stripe keys for Checkout, portal and webhook mode checks. Live keys require the production environment. Keep webhook signing secrets separate and continue to reject public keys.
- 2026-12-29: Prompt non-Swedish EU stores for optional VAT IDs in Stripe. Follow signed EU VAT verification events for plans and credit packs. Show unresolved checks to platform hosts only. Keep fingerprints and status, never VAT numbers. No automatic tax, invoice or access changes.
- 2026-12-29: Show hosted owners a Stockholm calendar countdown, with stronger prompts at 30, 14 and 3 days. Send one owner reminder at 30 days. Catch up with the current count until the week reminder takes precedence. Keep the actual expiry instant and first-charge notices unchanged.
- 2026-12-29: Keep credit purchases off until explicitly enabled. Settle a paid pack once per Checkout session across immediate and delayed payment events. Keep outstanding settlements active while new sales are off. Require a paid receipt on every new purchase row, including during upgrades.
- 2026-12-29: Hosted subscriptions require a separate Stripe portal for card, billing address, VAT ID, invoice history and period-end cancellation. No plan changes or pauses. Leave account defaults alone.
- 2026-12-29: Store connector codes and tokens as a hash of the digest SQL accepts, verify PKCE from the verifier in SQL, show the receiving host on the consent page and leave proposal scopes unticked.
- 2026-12-30: Optional Turnstile gates password signup, confirmation resend and recovery. Verify on the server and require a short-lived recipient-bound receipt in the signed Auth email hook. Keep mobile codes, ticketed store activation, login and background jobs separate.
- 2026-12-30: Use application-domain links for Auth email verification. Keep the one-time hash in the URL fragment, verify through the configured Auth service and preserve the original PKCE callback. Never accept an arbitrary return host.
