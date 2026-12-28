// Deterministic exercise of the pipeline. No items from a real store.
export function demoCohort() {
  const at = (day) => new Date(Date.UTC(2026, 0, 1 + day, 12)).toISOString()
  const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0')
  const items = []
  function add(day, title, acceptedOre, finalOre, returned = false) {
    items.push({
      id: id(items.length + 1),
      acceptedAt: at(day),
      title,
      acceptedOre,
      sales:
        finalOre === null
          ? []
          : [
              {
                ore: finalOre,
                soldAt: at(day + 5),
                recordedAt: at(day + 6),
                returnedAt: returned ? at(day + 8) : null,
              },
            ],
    })
  }
  for (const [i, ore] of [14000, 16000, 18000, 21000].entries())
    add(i, 'Indigo denim jeans', 22000, ore)
  for (const [i, ore] of [22000, 32000, 25000].entries())
    add(i, 'Wool winter coat', 35000, ore)
  add(7, 'Indigo denim jeans', 90000, 89000, true)
  add(9, 'Wool winter coat', 46000, 40000)
  add(15, 'Indigo denim jeans', 19900, 15900)
  add(15, 'Wool winter coat', 34000, 33000)
  add(16, 'Indigo denim jeans', 21000, 17000, true)
  add(17, 'Wool winter coat', 36000, null)
  add(18, 'Silver lamp', 11000, 9500)
  add(19, null, 5000, 3500)
  add(25, 'Indigo denim jeans', 18500, 18000)
  return {
    version: 1,
    storeId: id(100),
    currency: 'SEK',
    from: at(15),
    to: at(26),
    asOf: at(60),
    items,
  }
}
