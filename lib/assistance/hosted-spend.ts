import { z } from 'zod'
import { boundedJson } from '../http/bounded-json'
import { guestPhotoClient } from '../platform/guest-photo-client'

// Standard list rates in nanodollars per token. No discounts are assumed.
// Reject unpriced models on capped accounts. Revisit these rates on model changes.
const inputRate = 750,
  outputRate = 4500,
  embeddingRate = 20
const tokens = z.number().int().nonnegative()
const responses = z.object({
  model: z.enum(['gpt-5.4-mini', 'gpt-5.4-mini-2026-03-17']),
  max_output_tokens: tokens.positive().max(8000),
  tools: z.array(z.object({ type: z.literal('web_search') })).optional(),
  max_tool_calls: tokens.max(4).optional(),
})

export function priceRequest(url: string, body: string) {
  const request = JSON.parse(body)
  if (url === 'https://api.openai.com/v1/embeddings') {
    const parsed = z
      .object({
        model: z.literal('text-embedding-3-small'),
        input: z.array(z.string().max(512)).min(1).max(24),
      })
      .parse(request)
    return {
      kind: 'embeddings',
      hold: parsed.input.length * 8192 * embeddingRate,
      cost: (raw: unknown) =>
        z
          .object({ usage: z.object({ prompt_tokens: tokens.positive() }) })
          .parse(raw).usage.prompt_tokens * embeddingRate,
    }
  }
  if (url !== 'https://api.openai.com/v1/responses')
    throw Error('UNPRICED_REQUEST')
  const p = responses.parse(request)
  if (p.tools?.length && !p.max_tool_calls) throw Error('UNBOUNDED_TOOLS')
  const tools = p.max_tool_calls ?? 0
  // Allow a fresh context per web search step and count all allowed searches
  // when the response cannot identify the exact billed tool calls.
  const search = tools * 10000000
  const hold =
    400000 * inputRate * (1 + tools) + p.max_output_tokens * outputRate + search
  return {
    kind: 'responses',
    hold,
    cost: (raw: unknown) => {
      const { usage } = z
        .object({
          usage: z.object({
            input_tokens: tokens.positive(),
            output_tokens: tokens,
          }),
        })
        .parse(raw)
      return (
        usage.input_tokens * inputRate +
        usage.output_tokens * outputRate +
        search
      )
    },
  }
}

export function sharedSearchKey() {
  const env = process.env
  if (
    env.KOMISIO_SIMILAR_SHARED_AI !== 'true' ||
    !env.KOMISIO_HOST_AI_MONTHLY_USD?.trim() ||
    env.KOMISIO_RECEPTION_AI_PROVIDER !== 'openai'
  )
    return undefined
  return env.KOMISIO_RECEPTION_AI_KEY?.trim() || undefined
}

export function hostedTransport(transport: typeof fetch): typeof fetch {
  const value = process.env.KOMISIO_HOST_AI_MONTHLY_USD?.trim()
  if (!value) return transport
  return async (url, init) => {
    const keys = [
      process.env.KOMISIO_RECEPTION_AI_KEY,
      process.env.KOMISIO_PRICE_GUIDE_KEY,
      process.env.KOMISIO_EMBEDDING_KEY,
    ]
      .map((k) => k?.trim())
      .filter(Boolean)
    const auth = new Headers(init?.headers).get('authorization')
    // A store's separately funded key stays outside the platform envelope.
    if (!keys.some((k) => auth === 'Bearer ' + k)) return transport(url, init)
    const cap = z.coerce.number().int().positive().max(100000).parse(value)
    if (typeof init?.body !== 'string') throw Error('UNPRICED_REQUEST')
    const plan = priceRequest(String(url), init.body)
    const client = guestPhotoClient()
    const { data: ticket, error } = await client.rpc('host_ai_reserve', {
      p_kind: plan.kind,
      p_nano: plan.hold,
      p_limit_usd: cap,
    })
    if (error || !z.uuid().safeParse(ticket).success)
      throw Error('AI_CAP_REACHED')
    // An interrupted or unmetered request keeps its hold. A definite refusal
    // before completion releases it. Never repeat a paid request on failure.
    async function settle(nano: number) {
      try {
        if (nano <= plan.hold)
          await client.rpc('host_ai_settle', { p_ticket: ticket, p_nano: nano })
      } catch {
        /* Uncertain settlement retains the reservation. */
      }
    }
    if (init.signal?.aborted) {
      await settle(0)
      init.signal.throwIfAborted()
    }
    const response = await transport(url, init)
    if (!response.ok) {
      if ([400, 401, 403, 404, 413, 422, 429].includes(response.status))
        await settle(0)
      return response
    }
    const data = await boundedJson(response, 524288)
    try {
      await settle(plan.cost(data))
    } catch {
      /* Missing usage keeps the full hold. */
    }
    return Response.json(data)
  }
}
