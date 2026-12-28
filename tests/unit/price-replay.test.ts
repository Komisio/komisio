import { it, expect, vi } from 'vitest'
import {
  evaluateReplay,
  latestSale,
  priorSales,
  replayCohort,
  type Ranking,
} from '@/lib/assistance/price-replay'
import { summarizePrices } from '@/lib/assistance/price-guide'

const day = 86400000
const when = (d: number) =>
  new Date(Date.UTC(2025, 0, 1) + d * day).toISOString()
const sold = (d: number, ore: number) => ({
  soldAt: when(d),
  recordedAt: when(d),
  returnedAt: null,
  ore,
})
const row = (n: number, d: number) => ({
  id: '10000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  title: 'Blue wool jacket',
  acceptedAt: when(d),
  acceptedOre: 17000,
  sales: [sold(d + 1, 16000)],
})
const raw = {
  version: 1,
  storeId: crypto.randomUUID(),
  currency: 'SEK',
  from: when(400),
  to: when(404),
  asOf: when(420),
  items: [row(1, 34), row(2, 35), row(3, 36), row(4, 400), row(5, 401)],
}
const parse = () => replayCohort.parse(raw)
it('only sees the preceding 365 days and strictly earlier sales and registrations', () => {
  const c = parse(),
    [a, b, d, t] = c.items
  expect(priorSales(c.items, t).map((h) => h.id)).toEqual([a.id, b.id, d.id])
  a.sales[0].soldAt--
  b.sales[0].recordedAt = t.acceptedAt
  d.sales[0].soldAt = t.acceptedAt
  expect(priorSales(c.items, t)).toEqual([])
  expect(
    priorSales(
      [
        {
          ...a,
          id: t.id,
          sales: [{ ...a.sales[0], soldAt: t.acceptedAt - day }],
        },
      ],
      t,
    ),
  ).toEqual([])
})
it('keeps a later return out of past decisions and handles resale only after recording', () => {
  const [a, , , t] = parse().items
  const previous = a.sales[0]
  previous.returnedAt = t.acceptedAt + day
  a.sales.push({
    ...previous,
    ore: 18900,
    soldAt: t.acceptedAt + day * 2,
    recordedAt: t.acceptedAt + day * 3,
    returnedAt: null,
  })
  expect(latestSale(a, t.acceptedAt)?.ore).toBe(16000)
  expect(latestSale(a, t.acceptedAt + day)).toBeNull()
  expect(latestSale(a, t.acceptedAt + day * 3)).toBeNull()
  expect(latestSale(a, t.acceptedAt + day * 3 + 1)?.ore).toBe(18900)
})
it('rejects duplicate items, reversed windows, foreign fields and bad dates', () => {
  for (const bad of [
    { items: [...raw.items, raw.items[0]] },
    { from: raw.to },
    { asOf: raw.from },
    { items: [{ ...row(6, 401), currency: 'EUR' }] },
    { items: [{ ...row(6, 401), sales: [sold(400, 20000)] }] },
    { items: [{ ...row(6, 401), title: 'person@example.org' }] },
  ]) {
    expect(replayCohort.safeParse({ ...raw, ...bad }).success).toBe(false)
  }
})
function ranked() {
  const c = parse(),
    ranks = new Map<string, Ranking>()
  for (const target of c.items.slice(3)) {
    const rows = c.items.slice(0, 3).map((i, n) => ({
      id: i.id,
      title: i.title!,
      state: 'sold' as const,
      days: 1,
      acceptedOre: null,
      soldOre: 14000 + n * 2000,
    }))
    ranks.set(target.id, { text: rows, hybrid: rows })
  }
  return { c, ranks }
}
it('compares paired errors and counts abstentions without crediting the fallback', async () => {
  const { c, ranks } = ranked()
  c.items[4].sales[0].ore = 30000
  const select = vi
    .fn()
    .mockResolvedValueOnce(
      summarizePrices(ranks.get(c.items[3].id)!.hybrid!, 'selected'),
    )
    .mockResolvedValueOnce({ basis: 'abstain' })
  const result = await evaluateReplay(c, ranks, true, select)
  expect(result.hybrid).toMatchObject({
    scored: 2,
    meanAbsoluteErrorOre: 7000,
    within20Pct: 50,
  })
  expect(result.selected).toMatchObject({
    attempts: 2,
    abstained: 1,
    coveragePct: 50,
    scored: 1,
  })
  expect(result.paired.selectedVsHybrid).toEqual({
    count: 1,
    improved: 0,
    tied: 1,
    worse: 0,
    meanReductionOre: 0,
  })
  expect(result.paired.selectedVsAccepted?.meanReductionOre).toBe(1000)
})
it('excludes missing outcomes, reports null error for no pairs and separates provider failures', async () => {
  const { c, ranks } = ranked()
  c.items[3].sales = []
  c.items[4].sales[0].returnedAt = c.asOf - day
  c.items[4].title = null
  const result = await evaluateReplay(c, ranks, true, async () => {
    throw Error()
  })
  expect(result).toMatchObject({
    targets: 2,
    scorable: 0,
    returned: 1,
    unsold: 1,
    missingText: 1,
  })
  expect(result.selected).toMatchObject({
    attempts: 1,
    failures: 1,
    abstained: 0,
  })
  expect(result.text).toMatchObject({
    coveragePct: 50,
    soldCoveragePct: null,
    meanAbsoluteErrorOre: null,
  })
  expect(result.paired.hybridVsText?.meanReductionOre).toBeNull()
})
