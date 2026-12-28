import { hostedTransport } from './hosted-spend'
import { z } from 'zod'
import { boundedJson } from '../http/bounded-json'

export const embeddingModel = 'text-embedding-3-small'
export const dimension = 512
export const itemText = z
  .string()
  .trim()
  .min(2)
  .max(512)
  .refine((text) => !/(?:@|https?:\/\/|www\.|(?:\d[ .()+-]*){7})/iu.test(text))
const vector = z
  .array(z.number().finite().max(1).min(-1))
  .length(dimension)
  .refine((v) => v.some((x) => Math.abs(x) > 1e-8))
const answer = z.object({
  model: z.string(),
  data: z
    .array(
      z.object({ index: z.number().int().nonnegative(), embedding: vector }),
    )
    .max(24),
  usage: z.object({ prompt_tokens: z.number().int().nonnegative() }),
})

/** No generic provider credentials, URLs, retries, media or identity metadata. */
export async function embedItems(
  texts: string[],
  key: string,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
) {
  const input = z.array(itemText).min(1).max(24).parse(texts)
  if (!key.trim()) throw Error('EMBEDDING_UNAVAILABLE')
  const send = hostedTransport(transport)
  const response = await send('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal,
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      input,
      model: embeddingModel,
      dimensions: dimension,
      encoding_format: 'float',
    }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Error('EMBEDDING_FAILED')
  }
  const value = answer.parse(await boundedJson(response, 524288))
  const rows = value.data.sort((a, b) => a.index - b.index)
  if (
    value.model !== embeddingModel ||
    rows.length !== input.length ||
    rows.some((r, i) => r.index !== i)
  )
    throw Error('EMBEDDING_MISMATCH')
  return {
    vectors: rows.map((r) => r.embedding),
    tokens: value.usage.prompt_tokens,
  }
}
