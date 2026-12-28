import { z } from 'zod'
import { itemText } from './item-embeddings'
import { summarizePrices, type PriceGuide } from './price-guide'
import { currencyCode } from '../engine/money'
import type { SimilarResult } from '../engine/similar-items'

const time = z.iso
  .datetime({ offset: true })
  .transform((s) => Date.parse(s))
  .pipe(z.number().finite())
const amount = z.number().int().positive().max(99999999999)
const sale = z.strictObject({
  soldAt: time,
  recordedAt: time,
  returnedAt: time.nullable(),
  ore: amount,
})
const item = z.strictObject({
  id: z.uuid().transform((s) => s.toLowerCase()),
  acceptedAt: time,
  title: itemText.nullable(),
  acceptedOre: amount.nullable(),
  sales: z.array(sale).max(100),
})
const year = 365 * 86400000
export const replayCohort = z
  .strictObject({
    version: z.literal(1),
    storeId: z.uuid(),
    currency: currencyCode,
    from: time,
    to: time,
    asOf: time,
    items: z.array(item).min(1).max(5000),
  })
  .refine(
    (c) =>
      c.from < c.to &&
      c.to <= c.asOf &&
      new Set(c.items.map((i) => i.id)).size === c.items.length &&
      c.items.some((i) => i.acceptedAt >= c.from) &&
      c.items.every(
        (i) =>
          i.acceptedAt < c.to &&
          i.sales.every(
            (s) =>
              s.soldAt >= i.acceptedAt &&
              s.recordedAt >= i.acceptedAt &&
              (s.returnedAt === null || s.returnedAt >= s.recordedAt),
          ),
      ),
  )
type Item = z.infer<typeof item>
type Cohort = z.infer<typeof replayCohort>
type Match = SimilarResult['matches'][number]
export type Ranking = { text: Match[]; hybrid?: Match[] }
export type ReplaySelection = (
  title: string,
  rows: Match[],
) => Promise<PriceGuide>

function knownSales(i: Item, at: number) {
  return i.sales.filter((s) => s.soldAt < at && s.recordedAt < at)
}
export function latestSale(i: Item, at: number) {
  return (
    knownSales(i, at)
      .filter((s) => s.returnedAt === null || s.returnedAt > at)
      .sort((a, b) => b.soldAt - a.soldAt || b.recordedAt - a.recordedAt)[0] ??
    null
  )
}

// Keep each target's actual outcome separate from its evidence. One row per
// source item and only sales known strictly before this target's acceptance.
export function priorSales(items: Item[], target: Item) {
  return items.flatMap((i) => {
    if (i.id === target.id || !i.title || i.acceptedAt >= target.acceptedAt)
      return []
    const s = latestSale(i, target.acceptedAt)
    if (!s || s.soldAt < target.acceptedAt - year) return []
    return [{ id: i.id, soldAt: s.soldAt, title: i.title, ore: s.ore }]
  })
}

type Estimate = { ore: number; low: number; high: number }
type Method = 'accepted' | 'text' | 'hybrid' | 'selected'
type Trial = {
  actual: number | null
  estimates: Partial<Record<Method, Estimate>>
}
function ratio(n: number, d: number) {
  return d ? Math.round((1000 * n) / d) / 10 : null
}
function median(values: number[]) {
  if (!values.length) return null
  const v = [...values].sort((a, b) => a - b)
  const mid = Math.floor(v.length / 2)
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2)
}
function metrics(rows: Trial[], method: Method) {
  const predicted = rows.filter((r) => r.estimates[method])
  const sold = rows.filter((r) => r.actual !== null)
  const comparisons = predicted.flatMap((r) => {
    const e = r.estimates[method]!
    if (r.actual === null) return []
    return [
      {
        delta: e.ore - r.actual,
        actual: r.actual,
        inside: e.low <= r.actual && e.high >= r.actual,
      },
    ]
  })
  const n = comparisons.length
  return {
    predictions: predicted.length,
    coveragePct: ratio(predicted.length, rows.length),
    scored: n,
    soldCoveragePct: ratio(n, sold.length),
    medianAbsoluteErrorOre: median(comparisons.map((p) => Math.abs(p.delta))),
    meanAbsoluteErrorOre: n
      ? Math.round(comparisons.reduce((a, p) => a + Math.abs(p.delta), 0) / n)
      : null,
    medianSignedErrorOre: median(comparisons.map((p) => p.delta)),
    within20Pct: ratio(
      comparisons.filter((p) => Math.abs(p.delta) * 5 <= p.actual).length,
      n,
    ),
    rangeHitPct:
      method === 'accepted'
        ? null
        : ratio(comparisons.filter((p) => p.inside).length, n),
  }
}
function paired(rows: Trial[], base: Method, next: Method) {
  const deltas = rows.flatMap((r) => {
    const a = r.estimates[base],
      b = r.estimates[next]
    if (!a || !b || r.actual === null) return []
    return [Math.abs(a.ore - r.actual) - Math.abs(b.ore - r.actual)]
  })
  return {
    count: deltas.length,
    improved: deltas.filter((d) => d > 0).length,
    tied: deltas.filter((d) => d === 0).length,
    worse: deltas.filter((d) => d < 0).length,
    meanReductionOre: deltas.length
      ? Math.round(deltas.reduce((a, b) => a + b, 0) / deltas.length)
      : null,
  }
}

export async function evaluateReplay(
  c: Cohort,
  rankings: Map<string, Ranking>,
  vectors: boolean,
  select?: ReplaySelection,
) {
  const trials: Trial[] = []
  let unsold = 0,
    returned = 0,
    missingText = 0,
    abstained = 0,
    failures = 0,
    attempts = 0
  for (const target of c.items) {
    if (target.acceptedAt < c.from) continue
    const sale = latestSale(target, c.asOf)
    if (!sale) {
      if (knownSales(target, c.asOf).length) returned++
      else unsold++
    }
    const estimates: Trial['estimates'] = {}
    trials.push({ actual: sale?.ore ?? null, estimates })
    const ore = target.acceptedOre
    if (ore !== null) estimates.accepted = { ore, low: ore, high: ore }
    if (!target.title) {
      missingText++
      continue
    }
    const ranking = rankings.get(target.id)
    if (!ranking || (vectors && !ranking.hybrid)) throw Error('MISSING_RANKING')
    const baseline = summarizePrices(ranking.text)
    if ('ore' in baseline) estimates.text = baseline
    if (!vectors || !ranking.hybrid) continue
    const hybrid = summarizePrices(ranking.hybrid)
    if (!('ore' in hybrid)) continue
    estimates.hybrid = hybrid
    if (!select) continue
    attempts++
    try {
      const guide = await select(target.title, ranking.hybrid)
      if (guide.basis === 'selected') estimates.selected = guide
      else if (guide.basis === 'abstain') abstained++
      else failures++
    } catch {
      failures++
    }
  }
  return {
    currency: c.currency,
    targets: trials.length,
    unsold,
    returned,
    missingText,
    scorable: trials.length - unsold - returned,
    accepted: metrics(trials, 'accepted'),
    text: metrics(trials, 'text'),
    hybrid: vectors ? metrics(trials, 'hybrid') : null,
    selected: select
      ? { ...metrics(trials, 'selected'), attempts, abstained, failures }
      : null,
    paired: {
      textVsAccepted: paired(trials, 'accepted', 'text'),
      hybridVsText: vectors ? paired(trials, 'text', 'hybrid') : null,
      selectedVsHybrid: select ? paired(trials, 'hybrid', 'selected') : null,
      selectedVsAccepted: select
        ? paired(trials, 'accepted', 'selected')
        : null,
    },
  }
}
