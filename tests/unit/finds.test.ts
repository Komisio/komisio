import { it, expect, vi, afterEach } from 'vitest'
import sharp from 'sharp'
import { directoryQuery, storePath } from '@/lib/platform/directory'
import { POST } from '@/app/api/mobile/v1/scan/route'
import { destination } from '@/lib/assistance/finds'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
it('uses market paths independent of locale and validates bounded queries', () => {
  expect(storePath({ country: 'JP', slug: 'tokyo-shop' })).toBe(
    '/stores/jp/tokyo-shop',
  )
  expect(directoryQuery.parse({ country: 'se', q: '  Umeå ' })).toMatchObject({
    country: 'SE',
    q: 'Umeå',
  })
  for (const bad of [
    { country: '../se' },
    { page: '0' },
    { slug: 'a' },
    { q: 'a'.repeat(81) },
    { country: 'SE', slug: '../x' },
  ])
    expect(directoryQuery.safeParse(bad).success).toBe(false)
})
it('enforces explicit opt-in and persists only one compressed preview through the pilot server', async () => {
  const id = crypto.randomUUID(),
    storeId = crypto.randomUUID()
  const find = {
    storeId,
    observedAt: new Date().toISOString(),
    consent: 'private-preview-v1',
  }
  expect(destination.safeParse({ ...find, consent: undefined }).success).toBe(
    false,
  )
  const cap = 'a'.repeat(64)
  for (const [k, v] of Object.entries({
    KOMISIO_SCAN_USER_ID: id,
    KOMISIO_FINDS_SERVER_KEY: cap,
    KOMISIO_MOBILE_API_ENABLED: 'true',
    KOMISIO_RECEPTION_AI_KEY: 'fixture',
    KOMISIO_RECEPTION_AI_PROVIDER: 'openai',
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.test',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'fixture',
  }))
    vi.stubEnv(k, v)
  const jpeg = await sharp({
    create: { width: 720, height: 1024, channels: 3, background: 'green' },
  })
    .jpeg()
    .withMetadata()
    .toBuffer()
  const frame = jpeg.toString('base64')
  const req = (data: unknown) =>
    new Request('https://example.test/api/mobile/v1/scan', {
      method: 'POST',
      headers: {
        authorization:
          'Bearer ' +
          Buffer.from(JSON.stringify({ alg: 'test' })).toString('base64url') +
          '.' +
          Buffer.from(JSON.stringify({ aal: 'aal1', sub: id })).toString(
            'base64url',
          ) +
          '.' +
          Buffer.from('test').toString('base64url'),
        'content-type': 'application/json',
        'x-komisio-finds': 'not-trusted',
      },
      body: JSON.stringify(data),
    })
  let paid = 0
  const item = {
    category: 'jacka',
    color: 'grön',
    pattern: null,
    details: null,
    brand: null,
    size: null,
    price: null,
    material: null,
  }
  let usage: unknown
  let photo: Buffer | undefined
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(String(url)).pathname
    if (path === '/auth/v1/user')
      return Response.json({
        id,
        email: 'fixture@test.example',
        email_confirmed_at: '2026-01-01',
        app_metadata: {},
        factors: [],
      })
    const headers = new Headers(init.headers)
    if (path === '/v1/responses') {
      paid++
      expect(headers.has('x-komisio-finds')).toBe(false)
      return Response.json({
        status: 'completed',
        usage: { input_tokens: 100, output_tokens: 100 },
        output: [
          {
            type: 'message',
            content: [{ type: 'output_text', text: JSON.stringify(item) }],
          },
        ],
      })
    }
    expect(headers.get('x-komisio-finds')).toBe(cap)
    if (path === '/rest/v1/rpc/record_scan_usage') {
      usage = JSON.parse(String(init.body))
      return new Response(null, { status: 204 })
    }
    if (path === '/rest/v1/rpc/finds_public_store')
      return Response.json([
        {
          currency: 'SEK',
          content_language: 'sv-SE',
          latitude: 59.384552,
          longitude: 13.479332,
        },
      ])
    if (path === '/rest/v1/rpc/finds_store')
      return Response.json([{ currency: 'SEK', content_language: 'sv-SE' }])
    if (path === '/rest/v1/rpc/record_find') {
      const body = JSON.parse(String(init.body))
      expect(body.p_item).toEqual(item)
      expect(body.p_store).toBe(storeId)
      photo = Buffer.from(body.p_preview, 'base64')
      return Response.json(id)
    }
    throw Error('Unexpected request')
  })
  expect(
    (await POST(req({ id, images: [frame], find: { ...find, consent: null } })))
      .status,
  ).toBe(400)
  const visit = {
    ...find,
    consent: 'public-preview-v1',
    location: {
      latitude: 59.386861,
      longitude: 13.480202,
      accuracy: 180,
      timestamp: Date.now(),
      mocked: false,
    },
  }
  vi.stubEnv('KOMISIO_PUBLIC_SCAN_ENABLED', undefined)
  const paused = await POST(req({ action: 'eligibility', storeId }))
  expect(await paused.json()).toEqual({ eligible: false })
  for (const payload of [
    { action: 'visit', find: visit },
    { id, images: [frame], find: visit },
  ]) {
    const blocked = await POST(req(payload))
    expect(blocked.status).toBe(422)
    expect(await blocked.json()).toEqual({ error: 'PUBLIC_SCAN_PAUSED' })
  }
  expect(paid).toBe(0)
  expect(photo).toBeUndefined()
  expect(usage).toBeUndefined()
  vi.stubEnv('KOMISIO_PUBLIC_SCAN_ENABLED', 'true')
  const check = await POST(req({ action: 'visit', find: visit }))
  expect(await check.json()).toEqual({ nearby: true })
  const outside = await POST(
    req({
      action: 'visit',
      find: { ...visit, location: { ...visit.location, latitude: 59.395 } },
    }),
  )
  expect(outside.status).toBe(422)
  expect(await outside.json()).toEqual({ error: 'OUTSIDE_STORE_RADIUS' })
  expect(paid).toBe(0)
  vi.stubEnv('KOMISIO_PUBLIC_SCAN_ENABLED', 'false')
  const r = await POST(req({ id, images: [frame, frame], find }))
  expect(await r.json()).toMatchObject({ saved: true, item })
  expect(paid).toBe(1)
  expect(usage).toMatchObject({
    p_completed: true,
    p_purpose: 'private',
    p_images: 2,
  })
  expect(photo?.length).toBeLessThanOrEqual(98304)
  const info = await sharp(photo!).metadata()
  expect(info.format).toBe('webp')
  expect(info.height).toBe(640)
  expect(info.exif).toBeUndefined()
})
