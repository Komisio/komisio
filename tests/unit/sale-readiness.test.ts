import { expect, test } from 'vitest'
import { saleVatScope } from '../../lib/engine/sale-search'
import { selectVatMode } from '../../lib/engine/vat'

test('sale hints follow mandatory VAT choices for frozen sale facts', () => {
  for (const [ownership, basis, field] of [
    ['store', undefined, 'vatModeStoreOwned'],
    ['consignment', 'inclusive', 'vatModeConsignmentPrivate'],
    ['consignment', 'exclusive', undefined],
  ] as const) {
    expect(saleVatScope(ownership, basis)).toBe(field)
    const mode = () =>
      selectVatMode(
        {
          ownership,
          sellerTaxable: basis === 'exclusive',
          marginAttested: false,
        },
        {},
      )
    if (field) expect(mode).toThrow('VAT_MODE_NOT_SET')
    else expect(mode()).toBe('consignment_business')
  }
  expect(saleVatScope(undefined, undefined)).toBeUndefined()
})
