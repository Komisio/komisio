import type { SupabaseClient } from '@supabase/supabase-js'
import {
  priceGuide,
  soldExamples,
  summarizePrices,
} from '@/lib/assistance/price-guide'
import { sharedSearchKey } from '@/lib/assistance/hosted-spend'
import { z } from 'zod'
import { itemText, embedItems } from '@/lib/assistance/item-embeddings'
import {
  readSimilarItems,
  reservePriceGuide,
  reserveSimilarQuery,
} from '@/lib/engine/similar-items'

export const similarCommand = z.strictObject({
  tenantId: z.uuid(),
  query: itemText,
  mode: z.enum(['hybrid', 'text', 'guide']),
})

export async function similarSearch(
  client: SupabaseClient,
  { tenantId, query, mode }: z.infer<typeof similarCommand>,
  signal: AbortSignal,
) {
  const env = process.env
  const key = env.KOMISIO_EMBEDDING_KEY?.trim() || sharedSearchKey()
  let vector: number[] | null = null
  if (
    mode !== 'text' &&
    key &&
    env.KOMISIO_RECEPTION_AI_PROVIDER === 'openai' &&
    (await reserveSimilarQuery(client, tenantId))
  ) {
    try {
      const usage = await embedItems(
        [query],
        key,
        AbortSignal.any([signal, AbortSignal.timeout(3500)]),
      )
      vector = usage.vectors[0]
    } catch {
      /* A text search remains available on provider errors. */
    }
  }
  const result = await readSimilarItems(
    client,
    tenantId,
    query,
    vector,
    mode === 'guide' ? 'sales' : 'all',
  )
  const examples = soldExamples(result.matches)
  const guideKey = env.KOMISIO_PRICE_GUIDE_KEY?.trim() || sharedSearchKey()
  let guide = mode === 'guide' ? summarizePrices(examples) : undefined
  if (
    mode === 'guide' &&
    examples.length >= 3 &&
    guideKey &&
    env.KOMISIO_RECEPTION_AI_PROVIDER === 'openai' &&
    (await reservePriceGuide(client, tenantId))
  ) {
    try {
      guide = await priceGuide(
        query,
        examples,
        guideKey,
        AbortSignal.any([signal, AbortSignal.timeout(7000)]),
      )
    } catch {
      /* Keep the descriptive median explicitly labelled as such. */
    }
  }
  return {
    ...result,
    guide,
    mode: vector ? 'hybrid' : mode === 'text' ? 'text' : 'fallback',
  }
}
