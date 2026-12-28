import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  hostedTransport,
  priceRequest,
  sharedSearchKey,
} from '@/lib/assistance/hosted-spend'
import { GET } from '@/app/api/automation/similar-index/route'
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/platform/guest-photo-client', () => ({
  guestPhotoClient: () => ({ rpc }),
}))
const url = 'https://api.openai.com/v1/responses'
const tenant = crypto.randomUUID(),
  ticket = crypto.randomUUID()
const init = {
  headers: { Authorization: 'Bearer fixture' },
  body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 160 }),
}
const transport = vi.fn()
beforeEach(() => {
  for (const [name, value] of Object.entries({
    KOMISIO_HOST_AI_MONTHLY_USD: '200',
    KOMISIO_RECEPTION_AI_KEY: 'fixture',
    KOMISIO_RECEPTION_AI_PROVIDER: 'openai',
    KOMISIO_INTAKE_ENABLED: 'true',
    KOMISIO_SIMILAR_TENANTS: tenant,
    KOMISIO_SIMILAR_SHARED_AI: 'true',
    CRON_SECRET: 'test-only-not-real-secret',
  }))
    vi.stubEnv(name, value)
  vi.stubGlobal('fetch', transport)
  rpc.mockImplementation(async (name: string) => ({
    data: name === 'host_ai_reserve' ? ticket : true,
  }))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
it('reserves the context before transport and accounts reported usage in USD nanodollars', async () => {
  transport.mockImplementation(async () => {
    expect(rpc).toHaveBeenCalledWith('host_ai_reserve', {
      p_limit_usd: 200,
      p_nano: 300720000,
      p_kind: 'responses',
    })
    return Response.json({
      usage: { input_tokens: 1000, output_tokens: 100 },
      status: 'completed',
    })
  })
  const response = await hostedTransport(transport)(url, init)
  expect((await response.json()).status).toBe('completed')
  expect(rpc).toHaveBeenLastCalledWith('host_ai_settle', {
    p_ticket: ticket,
    p_nano: 1200000,
  })
})
it('refuses capped, faulty and unpriced requests before calling the provider', async () => {
  rpc
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ error: true })
  for (let i = 0; i < 2; i++)
    await expect(hostedTransport(transport)(url, init)).rejects.toThrow(
      'AI_CAP_REACHED',
    )
  await expect(
    hostedTransport(transport)(url, { ...init, body: '{}' }),
  ).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
})
it('retains the hold on ambiguous responses and releases a definite refusal', async () => {
  transport
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
  await hostedTransport(transport)(url, init)
  expect(rpc).toHaveBeenCalledTimes(1)
  await hostedTransport(transport)(url, init)
  expect(rpc).toHaveBeenLastCalledWith('host_ai_settle', {
    p_ticket: ticket,
    p_nano: 0,
  })
})
it('respects separately funded credentials and requires explicit shared usage', async () => {
  vi.stubEnv('KOMISIO_SIMILAR_SHARED_AI', 'false')
  expect(sharedSearchKey()).toBeUndefined()
  transport.mockResolvedValue(new Response())
  await hostedTransport(transport)(url, {
    ...init,
    headers: { Authorization: 'Bearer other' },
  })
  expect(rpc).not.toHaveBeenCalled()
  vi.stubEnv('KOMISIO_HOST_AI_MONTHLY_USD', '')
  expect(hostedTransport(transport)).toBe(transport)
})
it('charges web searches conservatively within the hold', () => {
  const plan = priceRequest(
    url,
    JSON.stringify({
      ...JSON.parse(init.body),
      tools: [{ type: 'web_search' }],
      max_tool_calls: 4,
    }),
  )
  expect(plan.cost({ usage: { input_tokens: 100, output_tokens: 10 } })).toBe(
    40120000,
  )
  expect(plan.hold).toBeLessThan(2000000000)
})
it('requires cron authorization, embeds the leased page and writes matching rows', async () => {
  const endpoint = 'https://local.example/api/automation/similar-index'
  expect((await GET(new Request(endpoint))).status).toBe(401)
  expect(rpc).not.toHaveBeenCalled()
  const id = crypto.randomUUID()
  rpc.mockImplementation(async (name: string) => ({
    data: (
      {
        host_ai_reserve: ticket,
        host_ai_settle: true,
        host_ai_vector_batch: [{ id, text: 'blue shirt' }],
        host_ai_save_vectors: 1,
      } as Record<string, unknown>
    )[name],
  }))
  const vector = Array.from({ length: 512 }, (_, i) => Number(i === 0))
  transport.mockResolvedValueOnce(
    Response.json({
      model: 'text-embedding-3-small',
      data: [{ index: 0, embedding: vector }],
      usage: { prompt_tokens: 2 },
    }),
  )
  const response = await GET(
    new Request(endpoint, {
      headers: { authorization: 'Bearer test-only-not-real-secret' },
    }),
  )
  expect(await response.json()).toEqual({ indexed: 1, batches: 1 })
  expect(rpc).toHaveBeenCalledWith('host_ai_settle', {
    p_ticket: ticket,
    p_nano: 40,
  })
  expect(rpc).toHaveBeenCalledWith('host_ai_save_vectors', {
    p_tenant: tenant,
    p_rows: [{ id, doc: 'blue shirt', vec: JSON.stringify(vector) }],
  })
  expect(JSON.parse(transport.mock.calls[0][1].body).input).toEqual([
    'blue shirt',
  ])
})
