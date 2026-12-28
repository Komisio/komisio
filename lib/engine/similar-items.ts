import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { currencyCode } from './money'

const amount = z.number().int().nonnegative().nullable()
const result = z.object({
  currency: currencyCode,
  matches: z
    .array(
      z
        .object({
          id: z.guid(),
          title: z.string().max(512),
          state: z.enum(['sold', 'stock', 'ended']),
          days: z.number().int().nonnegative(),
          acceptedOre: amount,
          soldOre: amount,
          soldDate: z.iso.date().optional(),
        })
        .refine((row) => (row.state === 'sold') === (row.soldOre !== null)),
    )
    .max(6),
})
export type SimilarResult = z.infer<typeof result> & {
  mode: 'hybrid' | 'text' | 'fallback'
}

export function similarEnabled(
  tenant: string,
  env: Record<string, string | undefined> = process.env,
) {
  return (
    z.uuid().safeParse(tenant).success &&
    !!env.KOMISIO_SIMILAR_TENANTS?.split(',')
      .map((s) => s.trim())
      .includes(tenant)
  )
}

export async function reservePriceGuide(
  client: SupabaseClient,
  tenant: string,
) {
  const { data, error } = await client.rpc('reserve_price_guide', {
    p_tenant: tenant,
  })
  return !error && data === true
}

export async function reserveSimilarQuery(
  client: SupabaseClient,
  tenant: string,
) {
  const { data, error } = await client.rpc('reserve_similar_query', {
    p_tenant: tenant,
  })
  return !error && data === true
}

export async function readSimilarItems(
  client: SupabaseClient,
  tenant: string,
  query: string,
  vector: number[] | null,
  scope: 'all' | 'sales' = 'all',
) {
  const { data, error } = await client.rpc(
    scope === 'sales' ? 'similar_reception_sales' : 'similar_reception_items',
    {
      p_tenant: tenant,
      p_query: query,
      p_vector: vector ? JSON.stringify(vector) : null,
    },
  )
  if (error || !data) throw Error('SIMILAR_UNAVAILABLE')
  const parsed = result.parse(data)
  if (scope === 'sales') {
    const rows = parsed.matches
    if (
      rows.some(
        (row) => row.state !== 'sold' || !row.soldDate || !row.soldOre,
      ) ||
      new Set(rows.map((row) => row.id)).size !== rows.length
    )
      throw Error('INVALID_SALES_EVIDENCE')
  }
  return parsed
}
