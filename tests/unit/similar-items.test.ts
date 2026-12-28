import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  embedItems,
  embeddingModel,
  itemText,
} from '@/lib/assistance/item-embeddings'
import { similarEnabled } from '@/lib/engine/similar-items'
import { POST } from '@/app/api/reception/similar/route'
import { platformContext } from '@/lib/platform/context'

vi.mock('@/lib/platform/context', () => ({ platformContext: vi.fn() }))
const t = crypto.randomUUID()
const rpc = vi.fn()
const provider = vi.fn()
const base = 'https://local.example'
const unit = (axis: number) =>
  Array.from({ length: 512 }, (_, i) => Number(i === axis))
function output(data: object[]) {
  return Response.json({
    model: embeddingModel,
    data,
    usage: { prompt_tokens: 7 },
  })
}
function request(mode = 'hybrid', changes: object = {}) {
  return new Request(base + '/api/reception/similar', {
    method: 'POST',
    headers: { origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tenantId: t,
      query: 'blue denim',
      mode,
      ...changes,
    }),
  })
}
function context(overrides: object = {}) {
  vi.mocked(platformContext).mockResolvedValue({
    active: { id: t, role: 'staff' },
    client: { rpc },
    ...overrides,
  } as unknown as Awaited<ReturnType<typeof platformContext>>)
}
beforeEach(() => {
  context()
  for (const [k, v] of Object.entries({
    NEXT_PUBLIC_APP_URL: base,
    KOMISIO_INTAKE_ENABLED: 'true',
    KOMISIO_SIMILAR_TENANTS: t,
    KOMISIO_EMBEDDING_KEY: 'fixture',
    KOMISIO_RECEPTION_AI_PROVIDER: 'openai',
  }))
    vi.stubEnv(k, v)
  rpc.mockImplementation(async (name: string) =>
    name === 'reserve_similar_query'
      ? { data: true }
      : { data: { currency: 'SEK', matches: [] } },
  )
  provider.mockImplementation(async () =>
    output([{ index: 0, embedding: unit(0) }]),
  )
  vi.stubGlobal('fetch', provider)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
it('uses a bounded batch of descriptions and maps by index', async () => {
  const response = await embedItems(
    ['jacket', 'coat'],
    'fixture',
    new AbortController().signal,
    async (url, init) => {
      expect(url).toBe('https://api.openai.com/v1/embeddings')
      expect(JSON.parse(String(init?.body))).toEqual({
        input: ['jacket', 'coat'],
        model: embeddingModel,
        dimensions: 512,
        encoding_format: 'float',
      })
      return output([
        { index: 1, embedding: unit(2) },
        { index: 0, embedding: unit(1) },
      ])
    },
  )
  expect(response.tokens).toBe(7)
  expect(response.vectors).toEqual([unit(1), unit(2)])
})
it('rejects malformed, zero, duplicate and missing vectors', async () => {
  for (const data of [
    [{ index: 0, embedding: [1] }],
    [{ index: 0, embedding: unit(-1) }],
    [
      { index: 0, embedding: unit(0) },
      { index: 0, embedding: unit(1) },
    ],
    [],
  ]) {
    await expect(
      embedItems(
        ['a coat'],
        'fixture',
        new AbortController().signal,
        async () => output(data),
      ),
    ).rejects.toThrow()
  }
})
it('rejects likely contact details, unexpected metadata, tenant mismatch and wildcard configuration', async () => {
  expect(similarEnabled(t, { KOMISIO_SIMILAR_TENANTS: '*' })).toBe(false)
  for (const value of [
    '',
    'fake@example.test',
    '+46 70 123 45 67',
    'www.example.com',
    'x'.repeat(513),
  ])
    expect(itemText.safeParse(value).success).toBe(false)
  expect((await POST(request('hybrid', { seller: 'someone' }))).status).toBe(
    400,
  )
  expect(
    (await POST(request('hybrid', { tenantId: crypto.randomUUID() }))).status,
  ).toBe(403)
  vi.stubEnv('KOMISIO_SIMILAR_TENANTS', '')
  expect((await POST(request())).status).toBe(404)
  expect(rpc).not.toHaveBeenCalled()
  expect(provider).not.toHaveBeenCalled()
})
it('refuses support, missing MFA and readonly access before reserving', async () => {
  for (const v of [
    { support: {} },
    { mfaRequired: true },
    { active: { id: t, role: 'readonly' } },
  ]) {
    context(v)
    expect((await POST(request())).ok).toBe(false)
  }
  expect(rpc).not.toHaveBeenCalled()
  expect(provider).not.toHaveBeenCalled()
})
it('reserves one query and sends no IDs to OpenAI', async () => {
  const result = await POST(request())
  expect(result.headers.get('cache-control')).toContain('no-store')
  expect((await result.json()).mode).toBe('hybrid')
  expect(rpc).toHaveBeenNthCalledWith(1, 'reserve_similar_query', {
    p_tenant: t,
  })
  expect(JSON.parse(provider.mock.calls[0][1].body).input).toEqual([
    'blue denim',
  ])
  expect(provider.mock.calls[0][1].body).not.toContain(t)
  expect(JSON.parse(rpc.mock.calls[1][1].p_vector)).toEqual(unit(0))
})
it('uses text only without quota or on explicit local search', async () => {
  rpc.mockResolvedValueOnce({ data: false })
  expect((await (await POST(request())).json()).mode).toBe('fallback')
  expect((await (await POST(request('text'))).json()).mode).toBe('text')
  expect(rpc).toHaveBeenCalledTimes(3)
  expect(provider).not.toHaveBeenCalled()
})
it('falls back without retry and rejects a spurious sold amount', async () => {
  provider.mockImplementationOnce(() => Response.json({}, { status: 429 }))
  expect((await (await POST(request())).json()).mode).toBe('fallback')
  expect(provider).toHaveBeenCalledTimes(1)
  expect(rpc.mock.calls[1][1].p_vector).toBeNull()
  rpc.mockResolvedValueOnce({
    data: {
      currency: 'SEK',
      matches: [
        {
          id: t,
          state: 'stock',
          title: 'coat',
          days: 1,
          soldOre: 20000,
          acceptedOre: 30000,
        },
      ],
    },
  })
  expect((await POST(request('text'))).status).toBe(503)
})
