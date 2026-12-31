import { randomUUID } from 'node:crypto'
import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { draftShop } from '../fixtures/shopify-draft'
import { exportShopifyItem } from '../../lib/engine/shopify-products'
import { seal } from '../../lib/platform/credentials'

vi.mock('../../lib/engine/shopify-media', () => ({
  readShopifyMedia: async () => ({
    context: {
      productGid: null,
      connectionRevision: '1',
      legacy: { status: 'none' },
    },
    approved: {
      requestId: randomUUID(),
      version: 1,
      images: ['cover', 'second'].map((photoId) => ({
        photoId,
        derivative: { sha256: photoId },
        mediaGid: null,
      })),
    },
  }),
  readApprovedShopifyWebCopy: async (
    _: unknown,
    { photoId }: { photoId: string },
  ) => new Uint8Array([255, 216, photoId === 'cover' ? 1 : 2, 255, 217]),
}))

function fixture() {
  const remote = draftShop()
  const tenantId = randomUUID(),
    itemId = randomUUID(),
    exportId = randomUUID()
  const source = {
    KOMISIO_CREDENTIAL_KEY: 'ba'.repeat(32),
    SHOPIFY_CLIENT_ID: 'synthetic',
    SHOPIFY_CLIENT_SECRET: 'fixture',
    SHOPIFY_PILOT_TENANT_ID: tenantId,
  }
  const cipher = seal(
    'shopify-connection',
    { accessToken: 'fixture', refreshToken: null },
    source,
  )
  const shopDomain = 'fixture.myshopify.com'
  const payload = {
    title: 'Synthetic',
    category: null,
    sku: 'K-' + itemId,
    reference: 'Fixture',
    price: '12.00',
    currency: 'SEK',
    quantity: 1,
    syncSettings: {
      mode: 'web',
      locationId: 'gid://shopify/Location/1',
      locationName: 'Synthetic',
      webPublicationId: 'gid://shopify/Publication/1',
      posPublicationId: null,
    },
  }
  let checkpoint: { step: number; receipt: unknown } = {
    step: 0,
    receipt: null,
  }
  let complete: string | null = null,
    stale = false
  const errors: string[] = []
  const ok = (data: unknown) => ({ data, error: null })
  let reconciled = false,
    denyStep = 0
  const rpc = async (name: string, args: Record<string, string>) => {
    switch (name) {
      case 'shopify_draft_proof':
        return ok(checkpoint)
      case 'shopify_draft_reconciled':
        return ok(reconciled)
      case 'integration_sync_preferences':
        return ok([
          {
            provider: 'shopify',
            connectionId: shopDomain,
            revision: null,
            images: true,
          },
        ])
      case 'tenant_role':
        return ok('owner')
      case 'read_shopify_connection':
        return ok({
          shopDomain,
          shopName: 'Synthetic',
          currency: 'SEK',
          cipher,
          scope: 'write_products',
          expiresAt: null,
          revision: '1',
          control: '1',
          reviewed: true,
        })
      case 'prepare_shopify_product':
        return ok(exportId)
      case 'shopify_draft_step':
        if (stale || (denyStep === checkpoint.step + 1 && args.p_receipt))
          return { data: null, error: { message: 'SHOPIFY_MEDIA_CHANGED' } }
        if (
          args.p_expected !== null &&
          Number(args.p_expected) !== checkpoint.step
        )
          return { data: null, error: { message: 'SHOPIFY_DRAFT_BUSY' } }
        if (args.p_receipt)
          checkpoint = { step: checkpoint.step + 1, receipt: args.p_receipt }
        return ok(checkpoint)
      case 'shopify_draft_result':
        if (args.p_error) errors.push(args.p_error)
        return ok(complete)
      case 'finish_shopify_product':
        if (args.p_status === 'synced') complete = args.p_product_gid
        return ok(exportId)
      default:
        throw new Error('Unexpected database command')
    }
  }
  const query = {
    select: () => query,
    eq: () => query,
    single: async () => ok({ payload, product_gid: null }),
  }
  const client = { rpc, from: () => query } as unknown as SupabaseClient
  const run = () =>
    exportShopifyItem(
      client,
      { tenantId, itemId, requestId: randomUUID() },
      source,
      remote.http,
    )
  return {
    ...remote,
    deny: (n: number) => {
      denyStep = n
    },
    reconcile: () => {
      reconciled = true
    },
    forge: () => {
      complete = remote.product.id
    },
    run,
    payload,
    errors,
    change: () => {
      stale = true
    },
  }
}
describe('reviewed Shopify publication', () => {
  it('holds a replacement made before retrying an interrupted activation', async () => {
    const s = fixture()
    s.flags.loseActivation = true
    await expect(s.run()).rejects.toThrow('SHOPIFY_DRAFT_PENDING')
    s.product.status = 'DRAFT'
    s.flags.loseActivation = false
    s.media[0].updatedAt = 'later'
    s.media[0].image!.url = 'https://images.example/new.jpg'
    await expect(s.run()).rejects.toThrow('SHOPIFY_DRAFT_HELD')
    expect(s.product.status).toBe('DRAFT')
    expect(s.events.filter((e) => e === 'activate')).toHaveLength(1)
  })
  it('reconciles an accepted upload with a lost response and two retries', async () => {
    const s = fixture()
    s.flags.loseUpload = true
    await expect(s.run()).rejects.toThrow('SHOPIFY_DRAFT_PENDING')
    expect(s.product.status).toBe('DRAFT')
    expect(s.errors).toEqual(['SHOPIFY_DRAFT_PENDING'])
    await expect(s.run()).resolves.toMatchObject({ status: 'synced' })
    const length = s.events.length
    await expect(s.run()).resolves.toMatchObject({ status: 'synced' })
    expect(s.events).toHaveLength(length)
    expect(s.events.filter((e) => e === 'create')).toHaveLength(1)
    expect(s.events.filter((e) => e === 'attach')).toHaveLength(2)
    expect(s.media.map((m) => m.id.split('/').pop())).toEqual(['1', '2'])
    expect(s.media.every((m) => m.alt === s.payload.title)).toBe(true)
    expect(
      await Promise.all(
        s.uploads.map(async (b) => new Uint8Array(await b.arrayBuffer())[2]),
      ),
    ).toEqual([1, 2])
    expect(s.variant).toMatchObject({
      sku: s.payload.sku,
      inventoryQuantity: 1,
    })
    expect(s.events.slice(-7)).toEqual([
      'reorder',
      'poll',
      'done',
      'read',
      'activate',
      'read',
      'publish',
    ])
  })
  it.each([
    'loseProduct',
    'loseActivation',
    'failStage',
    'rejectImage',
  ] as const)('resumes safely after %s', async (key) => {
    const s = fixture()
    s.flags[key] = true
    await expect(s.run()).rejects.toThrow('SHOPIFY_DRAFT_PENDING')
    s.flags[key] = false
    await s.run()
    expect(s.events.filter((e) => e === 'create')).toHaveLength(1)
    expect(s.events.filter((e) => e === 'activate')).toHaveLength(1)
    expect(s.media).toHaveLength(2)
  })
  it.each([
    'missing',
    'rejectImage',
    'processing',
    'blockJob',
    'wrongOrder',
  ] as const)('does not activate with %s', async (key) => {
    const s = fixture()
    s.flags[key] = true
    await expect(s.run()).rejects.toThrow()
    expect(s.product.status).toBe('DRAFT')
    expect(s.events).not.toContain('activate')
    expect(s.events).not.toContain('publish')
  })
  it('waits across attempts for the original reorder job without another upload', async () => {
    const s = fixture()
    s.flags.blockJob = true
    await expect(s.run()).rejects.toThrow('SHOPIFY_DRAFT_PENDING')
    expect(s.product.status).toBe('DRAFT')
    s.flags.blockJob = false
    await s.run()
    expect(s.events.filter((e) => e === 'reorder')).toHaveLength(1)
    expect(s.events.filter((e) => e === 'attach')).toHaveLength(2)
    expect(s.product.status).toBe('ACTIVE')
  })
  it('keeps waiting when a missing response has no matching image yet', async () => {
    const s = fixture()
    s.flags.loseUpload = true
    s.flags.missing = true
    for (let i = 0; i < 3; i++)
      await expect(s.run()).rejects.toThrow('SHOPIFY_DRAFT_PENDING')
    expect(s.events.filter((e) => e === 'attach')).toHaveLength(1)
    expect(s.events).not.toContain('activate')
  })
  it('stops work when selection changes during the first upload', async () => {
    const s = fixture()
    s.flags.stale = s.change
    await expect(s.run()).rejects.toThrow('SHOPIFY_MEDIA_CHANGED')
    expect(s.media).toHaveLength(1)
    expect(s.events).not.toContain('activate')
  })
  it('recovers only the removed failed slot in the same draft', async () => {
    const s = fixture()
    s.flags.processing = true
    await expect(s.run()).rejects.toThrow()
    s.flags.processing = false
    s.media[0].status = 'READY'
    s.media[1].status = 'FAILED'
    await expect(s.run()).rejects.toThrow('SHOPIFY_DRAFT_HELD')
    s.media.splice(1, 1)
    await s.run()
    expect(s.events.filter((e) => e === 'create')).toHaveLength(1)
    expect(s.media.map((m) => m.id.split('/').pop())).toEqual(['3', '2'])
  })
  it('resolves a missing known ID only after reconciliation', async () => {
    const s = fixture()
    s.flags.missing = true
    await expect(s.run()).rejects.toThrow()
    s.flags.missing = false
    await expect(s.run()).rejects.toThrow()
    expect(s.media).toHaveLength(0)
    s.reconcile()
    await s.run()
    expect(s.media).toHaveLength(2)
    expect(s.events.filter((e) => e === 'create')).toHaveLength(1)
  })
  it.each([1, 3, 9])(
    'never sends a mutation refused at step %s and permits retry',
    async (n) => {
      const s = fixture()
      s.deny(n)
      await expect(s.run()).rejects.toThrow('SHOPIFY_MEDIA_CHANGED')
      expect(s.events).not.toContain(
        n === 1 ? 'create' : n === 3 ? 'attach' : 'activate',
      )
      s.deny(0)
      await s.run()
      expect(s.media).toHaveLength(2)
      expect(s.events.filter((e) => e === 'create')).toHaveLength(1)
    },
  )
  it('holds a forged success without a verified final receipt', async () => {
    const s = fixture()
    s.flags.loseUpload = true
    await expect(s.run()).rejects.toThrow()
    s.forge()
    await expect(s.run()).rejects.toThrow('SHOPIFY_DRAFT_HELD')
  })
  it('retries a definite create rejection after checking the SKU again', async () => {
    const s = fixture()
    s.flags.rejectProduct = true
    await expect(s.run()).rejects.toThrow()
    s.flags.rejectProduct = false
    await s.run()
    expect(s.media).toHaveLength(2)
  })
  it('holds a foreign SKU without sending a mutation', async () => {
    const s = fixture()
    s.flags.foreign = true
    await expect(s.run()).rejects.toThrow()
    expect(s.events).not.toContain('create')
  })
  it('never restores changed inventory or overwrites an unrecognized listing', async () => {
    const s = fixture()
    s.flags.loseProduct = true
    await expect(s.run()).rejects.toThrow()
    s.variant.inventoryQuantity = 0
    await expect(s.run()).rejects.toThrow('SHOPIFY_DRAFT_HELD')
    s.variant.inventoryQuantity = 1
    s.product.marker.value = randomUUID()
    await expect(s.run()).rejects.toThrow()
    expect(s.events.filter((e) => e === 'create')).toHaveLength(1)
    expect(s.media).toHaveLength(0)
  })
})
