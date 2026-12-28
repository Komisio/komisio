import sharp from 'sharp'
import { readItemPhotoBytes } from '@/lib/engine/item-photos'
vi.mock('@/lib/engine/item-photos', () => ({ readItemPhotoBytes: vi.fn() }))
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/mobile/v1/store-tools/route'
import {
  mobileStoreIdentity,
  MobileRequestError,
} from '@/lib/platform/mobile-seller'
import { readHostSupport } from '@/lib/engine/host-support'
vi.mock('@/lib/platform/mobile-seller', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/platform/mobile-seller')>()),
  mobileStoreIdentity: vi.fn(),
}))
vi.mock('@/lib/engine/host-support', () => ({ readHostSupport: vi.fn() }))
const id = crypto.randomUUID(),
  other = crypto.randomUUID(),
  user = crypto.randomUUID()
const rpc = vi.fn(),
  roles = vi.fn(),
  eq = vi.fn()
function setup(role = 'admin') {
  roles.mockResolvedValue({
    data: [
      { tenant_id: id, role, tenants: { id, name: 'Sample' } },
      {
        tenant_id: other,
        role: 'owner',
        tenants: { id: other, name: 'Excluded' },
      },
    ],
  })
  eq.mockReturnValue({ in: roles })
  vi.mocked(mobileStoreIdentity).mockResolvedValue({
    userId: user,
    client: { rpc, from: () => ({ select: () => ({ eq }) }) },
  } as unknown as Awaited<ReturnType<typeof mobileStoreIdentity>>)
}
beforeEach(() => {
  vi.stubEnv('KOMISIO_MOBILE_API_ENABLED', 'true')
  vi.stubEnv('KOMISIO_INTAKE_ENABLED', 'true')
  vi.stubEnv('KOMISIO_SIMILAR_TENANTS', id)
  vi.stubEnv('KOMISIO_RECEPTION_AI_PROVIDER', 'disabled')
  vi.mocked(readHostSupport).mockResolvedValue(null)
  setup()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
const send = (payload: object, origin?: string) =>
  POST(
    new Request('https://local.example/api/mobile/v1/store-tools', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(origin ? { origin } : {}),
      },
      body: JSON.stringify(payload),
    }),
  )
const search = {
  action: 'search',
  tenantId: id,
  query: 'blue denim',
  mode: 'text',
}
it.each(['owner', 'admin'])(
  'lists only authorized stores for %s and scopes searches',
  async (role) => {
    setup(role)
    const res = await send({ action: 'stores' })
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toEqual({ stores: [{ id, name: 'Sample' }] })
    expect(eq).toHaveBeenCalledWith('user_id', user)
    expect(roles).toHaveBeenCalledWith('role', ['owner', 'admin'])
    rpc.mockResolvedValue({ data: { currency: 'SEK', matches: [] } })
    expect(await (await send(search)).json()).toMatchObject({
      mode: 'text',
      matches: [],
    })
    expect(rpc).toHaveBeenCalledWith('similar_reception_items', {
      p_tenant: id,
      p_query: search.query,
      p_vector: null,
    })
    expect(
      await (await send({ ...search, mode: 'guide' })).json(),
    ).toMatchObject({ mode: 'fallback', guide: { basis: 'insufficient' } })
  },
)
it('refuses other tenants, support, role changes and injected actions before AI', async () => {
  expect((await send({ ...search, tenantId: other })).status).toBe(403)
  expect((await send({ ...search, role: 'owner' })).status).toBe(400)
  expect((await send({ action: 'share', tenantId: id })).status).toBe(400)
  expect((await send(search, 'https://local.example')).status).toBe(403)
  vi.mocked(readHostSupport).mockResolvedValueOnce(
    {} as NonNullable<Awaited<ReturnType<typeof readHostSupport>>>,
  )
  expect((await send(search)).status).toBe(403)
  setup('staff')
  expect(await (await send({ action: 'stores' })).json()).toEqual({
    stores: [],
  })
  for (const body of [
    search,
    { action: 'index', tenantId: id, after: null },
    { action: 'snapshot', tenantId: id },
  ])
    expect((await send(body)).status).toBe(403)
  expect(
    (
      await POST(
        new Request('https://local.example/?tenant=' + id, {
          method: 'POST',
          headers: { 'content-type': 'image/jpeg' },
          body: 'x',
        }),
      )
    ).status,
  ).toBe(403)
  expect(rpc).not.toHaveBeenCalled()
})
it('preserves MFA and deployment controls', async () => {
  vi.mocked(mobileStoreIdentity).mockRejectedValueOnce(
    new MobileRequestError('MFA_REQUIRED', 403),
  )
  expect((await send(search)).status).toBe(403)
  vi.stubEnv('KOMISIO_INTAKE_ENABLED', 'false')
  expect((await send(search)).status).toBe(404)
})
it('returns inventory metrics without the market sharing or peer settings', async () => {
  rpc.mockResolvedValue({
    data: {
      currency: 'SEK',
      month: '2026-01-01',
      from: '2025-08-01',
      through: '2025-10-31',
      country: null,
      images: false,
      shared: false,
      sample: null,
      peers: null,
      categories: [],
    },
  })
  const value = await (await send({ action: 'snapshot', tenantId: id })).json()
  expect(value.categories).toEqual([])
  expect(value).not.toHaveProperty('shared')
  expect(value).not.toHaveProperty('peers')
})
it('scopes image access and returns thumbnails with the label price', async () => {
  vi.stubEnv('KOMISIO_CLIP_TOKEN', 'x'.repeat(32))
  vi.stubEnv('KOMISIO_CLIP_URL', 'https://images.example.test')
  const image = await sharp({
    create: { width: 320, height: 260, channels: 3, background: '#406f53' },
  })
    .jpeg()
    .toBuffer()
  const photo = crypto.randomUUID(),
    item = crypto.randomUUID()
  const fixture = vi.fn(async () =>
    Response.json({
      model: 'clip-vit-b32-int8-v1',
      vector: [1, ...Array(511).fill(0)],
    }),
  )
  vi.stubGlobal('fetch', fixture)
  vi.mocked(readItemPhotoBytes).mockResolvedValue({
    bytes: image,
    mime: 'image/jpeg',
    ext: 'jpg',
  })
  rpc.mockImplementation(async (name: string) => ({
    data: (
      {
        can_find_item_image: true,
        find_item_image: [{ id: item, title: 'Coat', photo }],
        item_label_facts: {
          id: item,
          reference: 'I-12345678',
          priceOre: '5900',
          currency: 'SEK',
          title: 'Coat',
        },
        pending_item_images: { jobs: [], cursor: null },
      } as Record<string, unknown>
    )[name],
  }))
  expect(await (await send({ action: 'open', tenantId: id })).json()).toEqual({
    id,
    name: 'Sample',
    images: true,
  })
  expect(
    await (await send({ action: 'index', tenantId: id, after: null })).json(),
  ).toEqual({ indexed: 0, skipped: 0, cursor: null })
  const query = (tenant: string, body: BodyInit) =>
    POST(
      new Request('https://local.example/?tenant=' + tenant, {
        method: 'POST',
        headers: { 'content-type': 'image/jpeg' },
        body,
      }),
    )
  expect((await query(other, new Uint8Array(image))).status).toBe(403)
  expect((await query(id, 'invalid')).status).toBe(400)
  expect(fixture).not.toHaveBeenCalled()
  const result = await query(id, new Uint8Array(image))
  expect(result.status).toBe(200)
  const { matches } = await result.json()
  expect(matches).toEqual([
    {
      id: item,
      title: 'Coat',
      preview: expect.any(String),
      price: { currency: 'SEK', ore: 5900 },
    },
  ])
  expect(
    (await sharp(Buffer.from(matches[0].preview, 'base64')).metadata()).width,
  ).toBe(240)
  expect(fixture).toHaveBeenCalledTimes(1)
  expect(readItemPhotoBytes).toHaveBeenCalledWith(
    expect.anything(),
    id,
    item,
    photo,
  )
})
