# Shopify POS checkout and return rehearsal

This exercise separates the local order and balance checks from evidence
that requires physical equipment. No store feature is enabled by running it.

## Local check

Use an isolated local Komisio test database with all migrations installed.
Set `TEST_DATABASE_URL` to its direct PostgreSQL URL on `127.0.0.1`. Run
from the repository root with development dependencies installed.

```sh
node --import tsx scripts/test-shopify-pos.mjs
```

The script runs the public engine commands in one transaction. It creates
two synthetic owners and stores, uses a simulated Shopify transport and
rolls back even on failure. It refuses a remote database URL. No Shopify
credentials, payment service, notifications or payout steps are needed.

| Fixture | Quantity | Listed SEK | Line discount SEK | Final SEK |
| --- | ---: | ---: | ---: | ---: |
| A · consignment | 1 | 200 | 20 | 180 |
| B · store-owned | 1 | 50 | 0 | 50 |
| Receipt | 2 | 250 | 20 | 230 |

The exercise renders two distinct Code 128 barcodes, decodes their pixels
and compares them with the exported variant barcodes. It checks the POS
channel and location, then matches the order, sale and original sale lines.
The complete refund lists B before A. Each reversal must reference the
correct original line even after the same refund is delivered again.
Only A contributes to the seller balance. Preview it before the sale, after
the sale and after the return. The credit and its reversal must cancel,
with no payout. This reads the ledger without issuing a statement.

Negative checks cover the default test-order hold, an unknown SKU in a
mixed cart, a different location and a second store receiving the first
store's evidence. None may produce a sale. The positive fixture explicitly
accepts test evidence only inside this transaction. Keep test imports
disabled in hosted and self-hosted operations.

## Physical check still required

Use a [Shopify development store](https://shopify.dev/docs/apps/build/stores/development-stores)
with isolated test stock and no live integrations. Use a compatible
[iOS or Android POS device](https://help.shopify.com/en/manual/sell-in-person/shopify-pos)
and a supported scanner such as the
[Socket Mobile S700](https://help.shopify.com/en/manual/sell-in-person/hardware/barcode-scanners/1d-pos-barcode-scanner).
Check [current device requirements](https://help.shopify.com/en/manual/sell-in-person/hardware/barcode-scanners/1d-pos-barcode-scanner/requirements)
and record the actual OS, POS app version, scanner model, firmware if shown
and pairing mode. The local fixture follows Admin GraphQL 2026-07. It does
not certify a device, a printer, a fiscal system or a different API version.

1. Confirm no live payment, customer account, receipt delivery, fulfillment,
   accounting export, automation or seller payout can be triggered. Use a
   dedicated location and a simulated tender permitted by that development
   store. Shopify's [test gateway](https://help.shopify.com/en/manual/checkout-settings/test-orders/payments-test-mode)
   does not work with POS. A [live card or Tap to Pay checkout](https://help.shopify.com/en/manual/sell-in-person/getting-started/setup-payment-method/test-transaction)
   moves real money. Stop if simulated tender is unavailable. Never switch
   to live payments or represent a real cash sale as a test.
2. Create two isolated test items matching the table. Confirm exactly one
   variant per barcode. Scan both printed labels with the paired scanner.
   Verify the item, quantity, store and location after each scan. Record
   camera use separately from an external scanner test.
3. Apply the fixed discount to A only. Verify each final line, currency
   and total on the device. Stop before checkout if the expected amounts
   differ. Use no customer details and skip receipt delivery.
4. Compare the POS receipt to the development order and its transactions.
   Keep the source evidence private. Use aliases in the checklist below.
   Record a missing device or channel as unknown. Do not infer the
   register from the location or equate the order name with a receipt ID.
5. Return the entire purchase against its original receipt, preferably
   selecting B first. Verify both refund links by original order-line ID.
   Compare the exact net amounts with the ledger preview for A. Check the
   return's restock decision separately. Stop on any mismatch.
6. Confirm no live charge, message, fulfillment, payout or export occurred.
   Pause the test connection, inspect pending work and archive only the
   synthetic products. Retain the original evidence for reconciliation.
   Never change historical rows to clear an exception.

### Evidence checklist

| Observation | Expected | Physical result |
| --- | --- | --- |
| Device and scanner | Supported model, version and pairing recorded | Unverified |
| Scans A and B | One matching variant each | Unverified |
| Receipt, order and tender | Linked, simulated only | Unverified |
| Channel, register, location | POS, independently identified device, selected location | Unverified |
| Original lines and net amounts | A 180 SEK, B 50 SEK | Unverified |
| Full return | Each refund refers to its own original line | Unverified |
| Settlement preview | Only A credited, fully reversed | Unverified |
| External effects | No real funds, message, payout or export | Unverified |

### Mapping limits

Komisio currently reads `sourceName`, `retailLocation.id`, order identity,
variant, SKU and discounted line totals. Its current order query does not
capture the [transaction device](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/OrderTransaction#field-OrderTransaction.fields.device)
or Shopify order-line IDs. The local line number is an ordinal. Compare
[LineItem.id](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/LineItem)
with [RefundLineItem.lineItem.id](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/RefundLineItem)
in the physical evidence before relying on a provider identity mapping.

Shopify [discountedTotalSet](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/LineItem#field-LineItem.fields.discountedTotalSet)
excludes order-level discounts and omits code-based discounts by default.
This rehearsal covers the fixed line reduction only. Reconcile allocated
discounts and actual receipt totals before accepting other discount paths.
