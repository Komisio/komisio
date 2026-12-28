import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { priceGuide, summarizePrices } from '@/lib/assistance/price-guide'
import { clipConfig, imageVector } from '@/lib/assistance/visual-search'
import { POST } from '@/app/api/intake/insights/route'
import { POST as similar } from '@/app/api/reception/similar/route'
import { platformContext } from '@/lib/platform/context'
import sharp from 'sharp'

vi.mock('@/lib/platform/context', () => ({ platformContext: vi.fn() }))
const t = crypto.randomUUID()
const base = 'https://local.example'
const rpc = vi.fn()
const provider = vi.fn()
const signal = new AbortController().signal
const sold = [12100, 51000, 24701, 29900].map((soldOre, i) => ({
  id: crypto.randomUUID(),
  title: 'Denim jacket ' + i,
  state: 'sold' as const,
  soldDate: '2026-12-05',
  days: 2,
  acceptedOre: 60500,
  soldOre,
}))
function context(role = 'staff', override: object = {}) {
  vi.mocked(platformContext).mockResolvedValue({
    active: { id: t, role },
    client: { rpc },
    ...override,
  } as unknown as Awaited<ReturnType<typeof platformContext>>)
}
function request(body: object, origin = base) {
  return new Request(base + '/api/intake/insights?tenant=' + t, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
function selection(indexes: number[]) {
  return Response.json({
    status: 'completed',
    output: [
      {
        type: 'message',
        content: [{ type: 'output_text', text: JSON.stringify({ indexes }) }],
      },
    ],
  })
}
beforeEach(() => {
  context()
  for (const [k, v] of Object.entries({
    NEXT_PUBLIC_APP_URL: base,
    KOMISIO_INTAKE_ENABLED: 'true',
    KOMISIO_SIMILAR_TENANTS: t,
    KOMISIO_EMBEDDING_KEY: '',
    KOMISIO_PRICE_GUIDE_KEY: 'fixture',
    KOMISIO_RECEPTION_AI_PROVIDER: 'openai',
    KOMISIO_CLIP_TOKEN: 'x'.repeat(32),
    KOMISIO_CLIP_URL: 'http://127.0.0.1:8791',
  }))
    vi.stubEnv(k, v)
  vi.stubGlobal('fetch', provider)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('uses only final amounts, rounds half a minor unit and drops unqualified evidence', () => {
  expect(
    summarizePrices([
      ...sold,
      { ...sold[0], state: 'stock', soldOre: null },
      { ...sold[0], title: 'a@example.org' },
    ]),
  ).toMatchObject({ ore: 27301, low: 12100, high: 51000 })
  expect(summarizePrices([sold[0], sold[1], sold[0]])).toEqual({
    basis: 'insufficient',
  })
})
it('sends descriptions only and computes the suggested price from the selected rows', async () => {
  provider.mockResolvedValue(selection([0, 2, 3]))
  const v = await priceGuide('denim jacket', sold, 'fixture', signal)
  expect(v).toMatchObject({
    basis: 'selected',
    ore: 24701,
    high: 29900,
    sources: [sold[0].id, sold[2].id, sold[3].id],
  })
  const payload = JSON.parse(provider.mock.calls[0][1].body)
  expect(payload.store).toBe(false)
  expect(JSON.parse(payload.input)).toEqual({
    target: 'denim jacket',
    examples: sold.map(({ title }, index) => ({ index, title })),
  })
})
it('abstains for duplicate or sparse choices, rejects fabricated sources and skips small samples', async () => {
  expect(
    await priceGuide('jacket', sold.slice(0, 2), 'fixture', signal),
  ).toEqual({ basis: 'insufficient' })
  expect(provider).not.toHaveBeenCalled()
  for (const indices of [[0, 0, 1], [0, 2], []]) {
    provider.mockResolvedValueOnce(selection(indices))
    expect(await priceGuide('jacket', sold, 'fixture', signal)).toEqual({
      basis: 'abstain',
    })
  }
  provider.mockResolvedValueOnce(selection([0, 1, 7]))
  await expect(priceGuide('jacket', sold, 'fixture', signal)).rejects.toThrow()
})
it('rejects invalid sale evidence before spending the selector allowance', async () => {
  const guide = () =>
    similar(request({ tenantId: t, query: 'denim', mode: 'guide' }))
  for (const matches of [
    [...sold, sold[0]],
    [...sold, { ...sold[0], id: crypto.randomUUID(), soldDate: undefined }],
    [{ ...sold[0], state: 'stock', soldOre: null }, ...sold.slice(1)],
  ]) {
    rpc.mockResolvedValueOnce({ data: { currency: 'SEK', matches } })
    expect((await guide()).status).toBe(503)
  }
  rpc.mockResolvedValueOnce({
    data: { currency: 'SEK', matches: sold.slice(0, 2) },
  })
  expect((await (await guide()).json()).guide.basis).toBe('insufficient')
  expect(rpc).toHaveBeenCalledTimes(4)
  expect(provider).not.toHaveBeenCalled()
})

it('requires explicit guide mode and quota, labels provider failure as an ordinary median', async () => {
  const search = (mode: string) =>
    similar(request({ tenantId: t, query: 'denim', mode })).then((x) =>
      x.json(),
    )
  let allowed = false
  rpc.mockImplementation(async (name) => ({
    data:
      name === 'reserve_price_guide'
        ? allowed
        : { currency: 'SEK', matches: sold },
  }))
  expect((await search('text')).guide).toBeUndefined()
  expect(rpc).toHaveBeenCalledTimes(1)
  expect(rpc.mock.calls[0][0]).toBe('similar_reception_items')
  expect((await search('guide')).guide.basis).toBe('median')
  expect(rpc.mock.calls[1][0]).toBe('similar_reception_sales')
  expect(provider).not.toHaveBeenCalled()
  allowed = true
  provider
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(selection([0, 1, 2]))
  expect((await search('guide')).guide.basis).toBe('median')
  expect((await search('guide')).guide.basis).toBe('selected')
})
const share = { action: 'share', share: true, month: '2026-12-01' }
it('blocks staff writes, support, incomplete MFA and foreign origins before any RPC', async () => {
  expect((await POST(request(share))).status).toBe(403)
  expect((await POST(request({ action: 'index', after: null }))).status).toBe(
    403,
  )
  context('owner', { support: true })
  expect((await POST(request(share))).status).toBe(403)
  context('owner', { mfaRequired: true })
  expect((await POST(request(share))).status).toBe(401)
  context('owner')
  expect((await POST(request(share, 'https://foreign.example'))).status).toBe(
    403,
  )
  expect((await POST(request({ ...share, rate: 70 }))).status).toBe(400)
  expect(rpc).not.toHaveBeenCalled()
})
it('permits withdrawal after feature removal but blocks new enrollment', async () => {
  context('owner')
  vi.stubEnv('KOMISIO_SIMILAR_TENANTS', '')
  rpc.mockResolvedValue({ data: false })
  expect((await POST(request(share))).status).toBe(403)
  expect(
    await (await POST(request({ ...share, share: false }))).json(),
  ).toEqual({ shared: false })
  expect(rpc).toHaveBeenCalledWith('share_store_market', {
    p_tenant: t,
    p_share: false,
    p_month: share.month,
  })
})
it('keeps the cursor for an empty page of previously indexed images', async () => {
  context('admin')
  rpc.mockResolvedValue({ data: { jobs: [], cursor: t } })
  expect(
    await (await POST(request({ action: 'index', after: null }))).json(),
  ).toEqual({ indexed: 0, skipped: 0, cursor: t })
  expect(provider).not.toHaveBeenCalled()
})
it('checks image policy before encoding and only sends decoded RGB to the configured model', async () => {
  const bytes = await sharp({
    create: { width: 24, height: 28, channels: 3, background: 'blue' },
  })
    .png()
    .toBuffer()
  const photo = () =>
    new Request(base + '/api/intake/insights?tenant=' + t, {
      method: 'POST',
      headers: { origin: base, 'content-type': 'image/png' },
      body: new Uint8Array(bytes),
    })
  rpc.mockResolvedValueOnce({ data: false })
  expect((await POST(photo())).ok).toBe(false)
  expect(provider).not.toHaveBeenCalled()
  const vector = Array.from({ length: 512 }, (_, i) => Number(i === 0))
  provider.mockResolvedValueOnce(Response.json({ model: 'other', vector }))
  await expect(imageVector(bytes, signal)).rejects.toThrow()
  provider.mockResolvedValueOnce(
    Response.json({ model: 'clip-vit-b32-int8-v1', vector }),
  )
  rpc.mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: [] })
  expect(await (await POST(photo())).json()).toEqual({ matches: [] })
  expect(provider.mock.calls[1][1].body.length).toBe(224 * 224 * 3)
  expect(rpc).toHaveBeenLastCalledWith('find_item_image', {
    p_tenant: t,
    p_vector: JSON.stringify(vector),
  })
  vi.stubEnv('KOMISIO_CLIP_URL', 'http://remote.example')
  expect(clipConfig()).toBeNull()
})
