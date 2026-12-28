import { afterEach, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import {
  scanWithOpenAI,
  scanEstimate,
  scanInput,
  scanImages,
} from '@/lib/assistance/scan-pilot'
import { POST } from '@/app/api/mobile/v1/scan/route'
const id = 'c35014ae-7131-45ab-9557-17800c975d6d'
const item = {
  category: 'skjorta',
  brand: null,
  price: null,
  material: null,
  color: 'blå',
  size: null,
  details: null,
  pattern: 'rutig',
}
const response = (data: unknown) =>
  Response.json({
    status: 'completed',
    usage: { input_tokens: 4000, output_tokens: 200 },
    output: [
      {
        type: 'message',
        content: [{ type: 'output_text', text: JSON.stringify(data) }],
      },
    ],
  })
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
it('requires a configured pilot and authenticated native account', async () => {
  const req = () =>
    new Request('https://test.invalid/api/mobile/v1/scan', { method: 'POST' })
  vi.stubEnv('KOMISIO_SCAN_USER_ID', '')
  expect((await POST(req())).status).toBe(404)
  vi.stubEnv('KOMISIO_SCAN_USER_ID', id)
  vi.stubEnv('KOMISIO_MOBILE_API_ENABLED', 'true')
  vi.stubEnv('KOMISIO_RECEPTION_AI_KEY', 'fixture')
  vi.stubEnv('KOMISIO_RECEPTION_AI_PROVIDER', 'openai')
  expect((await POST(req())).status).toBe(401)
  const browser = req()
  browser.headers.set('origin', 'https://test.invalid')
  expect((await POST(browser)).status).toBe(403)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.test')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'test')
  const wrong = req()
  wrong.headers.set('authorization', 'Bearer aaa.bbb.ccc')
  vi.stubGlobal('fetch', async () =>
    Response.json({
      id: crypto.randomUUID(),
      email: 'wrong@example.test',
      email_confirmed_at: '2026-01-01',
      app_metadata: {},
    }),
  )
  expect((await POST(wrong)).status).toBe(403)
})
it('limits images and removes JPEG metadata', async () => {
  const data = (
    await sharp({
      create: { width: 24, height: 24, channels: 3, background: 'blue' },
    })
      .withMetadata()
      .jpeg()
      .toBuffer()
  ).toString('base64')
  expect(
    scanInput.safeParse({ id, images: [data, data, data, data] }).success,
  ).toBe(false)
  expect(
    scanInput.safeParse({ id, images: [data], model: 'untrusted' }).success,
  ).toBe(false)
  const images = await scanImages({ id, images: [data] })
  expect(
    (await sharp(Buffer.from(images[0].split(',')[1], 'base64')).metadata())
      .exif,
  ).toBeUndefined()
})
it('uses the fixed model, preserves missing fields and computes token cost', async () => {
  const result = await scanWithOpenAI(
    'fixture',
    ['one', 'two'],
    new AbortController().signal,
    async (url, init) => {
      expect(url).toBe('https://api.openai.com/v1/responses')
      const body = JSON.parse(String(init?.body))
      expect(body.store).toBe(false)
      expect(body.model).toBe('gpt-5.4-mini')
      expect(body.input[0].content).toHaveLength(3)
      expect(body.text.format.strict).toBe(true)
      return response({ ...item, price: { value: '199', evidence: 'art 199' } })
    },
  )
  expect(result.item).toEqual(item)
  expect(result.usage.estimatedUsd).toBeCloseTo(0.0039)
})
it('discounts reported hits once and marks missing or invalid counts', () => {
  const estimate = (cached_tokens: unknown) =>
    scanEstimate(
      {
        input_tokens: 4000,
        output_tokens: 200,
        input_tokens_details: { cached_tokens },
      },
      3,
    )
  expect(estimate(1024)).toMatchObject({
    images: 3,
    input: 4000,
    output: 200,
    cached: 1024,
    listUsd: 0.0039,
    savedUsd: 0.0006912,
    estimatedUsd: 0.0032088,
  })
  expect(estimate(0).cached).toBe(0)
  for (const n of [undefined, -1, 4001, 0.5])
    expect(estimate(n)).toMatchObject({
      cached: null,
      estimatedUsd: 0.0039,
      savedUsd: 0,
    })
})
it('meters reported tokens even if the answer cannot be indexed', async () => {
  const meter = vi.fn()
  await expect(
    scanWithOpenAI(
      'fixture',
      ['f'],
      new AbortController().signal,
      async () =>
        Response.json({
          status: 'incomplete',
          usage: {
            input_tokens: 4000,
            output_tokens: 200,
            input_tokens_details: { cached_tokens: 1024 },
          },
        }),
      false,
      meter,
    ),
  ).rejects.toThrow()
  expect(meter).toHaveBeenCalledWith(
    expect.objectContaining({
      cached: 1024,
      images: 1,
      estimatedUsd: 0.0032088,
    }),
  )
})
it('does not fabricate local results on errors', async () => {
  await expect(
    scanWithOpenAI('fixture', ['one'], new AbortController().signal, async () =>
      Response.json({ status: 'incomplete' }),
    ),
  ).rejects.toThrow()
})
it('sends sanitized images only after verifying the pilot and MFA, without forwarding the user token', async () => {
  vi.stubEnv('KOMISIO_SCAN_USER_ID', id)
  vi.stubEnv('KOMISIO_MOBILE_API_ENABLED', 'true')
  vi.stubEnv('KOMISIO_RECEPTION_AI_KEY', 'fixture')
  vi.stubEnv('KOMISIO_RECEPTION_AI_PROVIDER', 'openai')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.test')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'test')
  const encoded = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  const jwt = [
    encoded({ alg: 'test' }),
    encoded({ aal: 'aal1', sub: id }),
    encoded('test'),
  ].join('.')
  const image = (
    await sharp({
      create: { width: 40, height: 40, channels: 3, background: 'red' },
    })
      .jpeg()
      .toBuffer()
  ).toString('base64')
  const req = (data: unknown) =>
    new Request('https://test.invalid/api/mobile/v1/scan', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + jwt,
        'content-type': 'application/json',
      },
      body: JSON.stringify(data),
    })
  let paid = 0
  let metered: unknown
  let mfa = true
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (String(url).startsWith('https://example.test/auth/v1/user'))
      return Response.json({
        id,
        email: 'pilot@example.test',
        email_confirmed_at: '2026-01-01',
        app_metadata: {},
        factors: mfa ? [{ status: 'verified' }] : [],
      })
    if (String(url).endsWith('/rpc/record_scan_usage')) {
      metered = JSON.parse(String(init.body))
      return Response.json({ message: 'fixture unavailable' }, { status: 503 })
    }
    expect(String(url)).toBe('https://api.openai.com/v1/responses')
    expect(new Headers(init.headers).get('authorization')).toBe(
      'Bearer fixture',
    )
    expect(String(init.body)).not.toContain(jwt)
    paid++
    return response({ ...item, price: { value: '125', evidence: '125 kr' } })
  })
  expect((await POST(req({ id, images: [image] }))).status).toBe(403)
  mfa = false
  expect((await POST(req({ action: 'status' }))).status).toBe(200)
  expect(paid).toBe(0)
  const r = await POST(req({ id, images: [image] }))
  expect(r.status).toBe(200)
  expect(metered).toEqual({
    p_images: 1,
    p_cached: null,
    p_completed: true,
    p_input: 4000,
    p_output: 200,
    p_list: 3900000,
    p_saved: 0,
    p_model: 'gpt-5.4-mini',
    p_purpose: 'wardrobe',
  })
  expect((await r.json()).item.price).toBe('125')
  expect((await POST(req({ id, images: [image] }))).status).toBe(429)
  expect(paid).toBe(1)
})

it.each(['199 kr/kg', '199 kr per kilo', '199 SEK / hg'])(
  'omits a weight price %s',
  async (evidence) => {
    const result = await scanWithOpenAI(
      'fixture',
      ['one'],
      new AbortController().signal,
      async () => response({ ...item, price: { value: '199', evidence } }),
    )
    expect(result.item.price).toBeNull()
  },
)
