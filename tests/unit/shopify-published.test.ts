import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { draftShop } from '../fixtures/shopify-draft'
import {
  publishedShopifyMedia,
  publishedCommand,
} from '../../lib/engine/shopify-published'
import { snapshot } from '../../lib/engine/shopify-published-state'
import { seal } from '../../lib/platform/credentials'

vi.mock('../../lib/engine/shopify-media', () => ({
  readShopifyMedia: async (client: { media: unknown }) => client.media,
  readApprovedShopifyWebCopy: async () =>
    new Uint8Array([255, 216, 1, 2, 255, 217]),
}))

const mid = (n: number) => 'gid://shopify/MediaImage/' + n
const photo = () => ({
  photoId: randomUUID(),
  derivative: { sha256: 'a'.repeat(64) },
  mediaGid: null as string | null,
})
function fixture(number = 1) {
  const tenantId = randomUUID(),
    itemId = randomUUID(),
    exportId = randomUUID(),
    marker = randomUUID()
  const source = {
    KOMISIO_SHOPIFY_VERIFIED_GALLERIES: '',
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
  const s = draftShop()
  const product = 'gid://shopify/Product/' + number
  const shopDomain = 'fixture.myshopify.com'
  const state = {
    enabled: true,
    reconciled: false,
    scope: 'write_products,write_files',
    revision: '1',
    control: '1',
    lost: false,
    stale: false,
    interrupt: false,
    delayed: false,
    fail: false,
    loseOrder: false,
    loseDetach: false,
    loseFinalRead: false,
    deny: false,
  }
  const original = [photo(), photo(), photo()]
  const approved = {
    version: 2,
    requestId: randomUUID(),
    images: [original[1], original[0]],
  }
  const context = {
    productGid: product,
    connectionRevision: '1',
    legacy: { status: 'none' } as {
      status: string
      mediaGid?: string
      photoId?: string
    },
  }
  const ids = {
    productGid: product,
    variantGid: s.variant.id,
    inventoryItemGid: s.variant.inventoryItem.id,
  }
  const img = (id: number) => ({
    id: mid(id),
    mediaContentType: 'IMAGE',
    createdAt: 'initial',
    updatedAt: 'initial',
    alt: 'Photo ' + id,
    status: 'READY',
    image: { url: 'https://images.example/' + id + '.jpg' },
  })
  const proof = seal(
    ['shopify-draft', tenantId, itemId, exportId, 1].join('/'),
    {
      marker,
      selection: original.map((i) => i.photoId + '/' + i.derivative.sha256),
      ids,
      media: [mid(11), mid(12), mid(13)],
      upload: null,
      reorder: null,
      activating: true,
      completed: true,
      fingerprints: snapshot([img(11), img(12), img(13)]).map((m) => m.hash),
    },
    source,
  )
  const draft = { exportId, proof: { step: 1, receipt: proof } }
  const saved = { step: 0, receipt: null as unknown }
  const ok = (data: unknown) => ({ data, error: null })
  const deny = (message: string) => ({ data: null, error: { message } })
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (args.p_tenant !== tenantId) return deny('FORBIDDEN')
    if (name === 'shopify_published_reconciled') return ok(state.reconciled)
    if (name === 'tenant_role') return ok('owner')
    if (name === 'read_shopify_connection')
      return ok({
        shopDomain,
        shopName: 'Synthetic',
        currency: 'SEK',
        cipher,
        scope: state.scope,
        expiresAt: null,
        revision: state.revision,
        control: state.control,
        reviewed: true,
      })
    if (
      name !== 'shopify_published_step' ||
      args.p_item !== itemId ||
      args.p_product !== product
    )
      throw new Error('Unexpected command')
    if (!state.enabled) return deny('SHOPIFY_MEDIA_DISABLED')
    if (args.p_revision !== state.revision)
      return deny('SHOPIFY_CONNECTION_CHANGED')
    if (
      args.p_approval !== approved.requestId ||
      (args.p_receipt && state.deny)
    )
      return deny('SHOPIFY_MEDIA_CHANGED')
    if (args.p_expected !== null && args.p_expected !== saved.step)
      return deny('SHOPIFY_MEDIA_BUSY')
    if (args.p_receipt) {
      saved.step++
      saved.receipt = args.p_receipt
    }
    return ok({
      ...saved,
      draft: saved.step || context.legacy.status === 'managed' ? null : draft,
      control: state.control,
    })
  }
  const client = {
    rpc,
    media: { context, approved },
  } as unknown as SupabaseClient
  const manual = img(99)
  s.media.push(img(11), manual, img(12), img(13))
  s.product.id = product
  s.product.status = 'ACTIVE'
  s.product.marker.value = marker
  const mutations: string[] = []
  const http: typeof fetch = async (url, init) => {
    if (init?.body instanceof FormData) return s.http(url, init)
    const { query, variables: v } = JSON.parse(String(init?.body))
    const json = (data: unknown) => Response.json({ data })
    if (query.includes('PublishedGallery')) {
      if (
        state.loseFinalRead &&
        mutations.includes('detach') &&
        saved.step === 3
      ) {
        state.loseFinalRead = false
        throw new Error('Dropped final verification')
      }
      expect(v.id).toBe(product)
      return json({
        product: {
          ...s.product,
          featuredMedia: { id: s.media[0]?.id },
          marker: context.legacy.status === 'managed' ? null : s.product.marker,
        },
      })
    }
    if (query.includes('stagedUploadsCreate')) {
      if (state.stale) manual.alt = 'Edited during staging'
      return s.http(url, init)
    }
    if (query.includes('productCreateMedia')) {
      expect(v.productId).toBe(product)
      mutations.push('attach')
      if (s.flags.rejectImage) return s.http(url, init)
      const image = {
        ...img(50 + mutations.length),
        alt: v.media[0].alt,
        status: state.delayed ? 'PROCESSING' : state.fail ? 'FAILED' : 'READY',
      }
      s.media.push(image)
      if (state.interrupt) state.enabled = false
      if (state.lost) {
        state.lost = false
        throw new Error('Timeout')
      }
      return json({
        productCreateMedia: { media: [image], mediaUserErrors: [] },
      })
    }
    if (query.includes('LabelDraft')) {
      expect(v.id).toBe(product)
      expect(v.media).toHaveLength(1)
      const item = s.media.find((m) => m.id === v.media[0].id)!
      expect(item).not.toBe(manual)
      mutations.push('label')
      item.alt = v.media[0].alt
      return json({ productUpdateMedia: { mediaUserErrors: [] } })
    }
    if (query.includes('OrderDraft')) {
      expect(v.id).toBe(product)
      expect(v.moves.every((m: { id: string }) => m.id !== manual.id)).toBe(
        true,
      )
      mutations.push('order')
      const response = await s.http(url, init)
      if (state.loseOrder) {
        await s.http(url, { body: JSON.stringify({ query: 'DraftJob' }) })
        await s.http(url, { body: JSON.stringify({ query: 'DraftJob' }) })
        throw new Error('Timeout')
      }
      return response
    }
    if (query.includes('DraftJob')) return s.http(url, init)
    if (query.includes('DetachPublishedImage')) {
      mutations.push('detach')
      const id = v.files[0].id
      expect(v.files).toEqual([{ id, referencesToRemove: [product] }])
      const pos = s.media.findIndex((m) => m.id === id)
      expect(pos).toBeGreaterThan(0)
      s.media.splice(pos, 1)
      if (state.loseDetach) throw new Error('Timeout')
      return json({ fileUpdate: { files: [{ id }], userErrors: [] } })
    }
    throw new Error('Unexpected provider request')
  }
  const call = (cmd: object) =>
    publishedShopifyMedia(client, { tenantId, itemId, ...cmd }, source, http)
  const review = async () => {
    const r = await call({ action: 'review' })
    if (!('review' in r) || !r.review) throw new Error('Review missing')
    return { action: 'sync', approvalId: r.approvalId, review: r.review }
  }
  const reconnect = () => {
    context.connectionRevision = state.revision = String(
      Number(state.revision) + 1,
    )
    approved.requestId = randomUUID()
    approved.version++
  }
  return {
    tenantId,
    itemId,
    original,
    approved,
    context,
    s,
    saved,
    source,
    state,
    manual,
    review,
    call,
    mutations,
    reconnect,
    order: () => s.media.map((n) => n.id),
  }
}

describe('Published product media', () => {
  it.each(Array.from({ length: 10 }, (_, i) => i + 1))(
    'orders product %i across reconnect and rollback',
    async (n) => {
      const f = fixture(n)
      const before = structuredClone(f.s.variant)
      const manual = structuredClone(f.manual)
      if (n % 2 === 0) f.approved.images.reverse()
      if (n % 3 === 0) f.approved.images.push(photo())
      if (n % 5 === 0) f.approved.images.unshift(photo())
      const intended = f.approved.images.map((i) => f.original.indexOf(i))
      const preview = await f.review()
      expect(f.mutations).toEqual([])
      f.reconnect()
      await expect(f.call(preview)).rejects.toThrow('SHOPIFY_MEDIA_CHANGED')
      const cmd = await f.review()
      await expect(f.call(cmd)).resolves.toMatchObject({
        status: 'synced',
        retained: [mid(13)],
      })
      const result = f.order()
      for (const [i, index] of intended.entries()) {
        if (index >= 0) expect(result[i]).toBe(mid(index + 11))
        else expect(result[i]).not.toBe(mid(99))
      }
      expect(result.slice(intended.length)).toEqual([mid(99), mid(13)])
      expect(f.manual).toEqual(manual)
      const calls = [...f.mutations]
      f.state.enabled = false
      await expect(f.call(cmd)).rejects.toThrow('SHOPIFY_MEDIA_DISABLED')
      f.state.enabled = true
      f.reconnect()
      await f.call(await f.review())
      expect(f.order()).toEqual(result)
      expect(f.mutations).toEqual(calls)
      expect(f.s.variant).toEqual(before)
      expect(f.s.product.id).toBe('gid://shopify/Product/' + n)
      expect(f.s.product.status).toBe('ACTIVE')
    },
  )

  it('recovers a lost attachment and two retries without another upload', async () => {
    const f = fixture()
    f.approved.images.unshift(photo())
    f.state.lost = true
    const cmd = await f.review()
    await expect(f.call(cmd)).rejects.toThrow('SHOPIFY_CONNECTION_FAILED')
    expect(f.order()[0]).toBe(mid(11))
    f.reconnect()
    const fresh = await f.review()
    await f.call(fresh)
    await f.call(fresh)
    expect(f.s.uploads).toHaveLength(1)
    expect(f.mutations).toEqual(['attach', 'label', 'order'])
    expect(f.order()).toEqual([mid(51), mid(12), mid(11), mid(99), mid(13)])
  })
  it('reconciles an accepted reorder with no job response', async () => {
    const f = fixture()
    f.state.loseOrder = true
    const cmd = await f.review()
    await expect(f.call(cmd)).rejects.toThrow()
    await f.call(cmd)
    expect(f.mutations).toEqual(['order'])
  })
  it('never promotes an unprocessed replacement and retries only after readiness', async () => {
    const f = fixture()
    f.approved.images.unshift(photo())
    f.state.delayed = true
    const cmd = await f.review()
    await expect(f.call(cmd)).rejects.toThrow('SHOPIFY_MEDIA_PENDING')
    expect(f.order()[0]).toBe(mid(11))
    f.s.media.at(-1)!.status = 'READY'
    await f.call(cmd)
    expect(f.order()[0]).toBe(mid(51))
    expect(f.s.uploads).toHaveLength(1)
  })
  it('keeps the working cover on a failed upload or processing error', async () => {
    const f = fixture()
    f.approved.images.unshift(photo())
    f.s.flags.failStage = true
    const cmd = await f.review()
    await expect(f.call(cmd)).rejects.toThrow()
    expect(f.order()[0]).toBe(mid(11))
    f.s.flags.failStage = false
    f.state.fail = true
    await expect(f.call(cmd)).rejects.toThrow('SHOPIFY_MEDIA_REVIEW')
    expect(f.order()[0]).toBe(mid(11))
    expect(f.mutations).toEqual(['attach'])
    f.s.media.pop() // the failed upload has been inspected and removed
    await expect(f.call(await f.review())).rejects.toThrow(
      'SHOPIFY_MEDIA_PENDING',
    )
    expect(f.mutations).toEqual(['attach'])
    f.state.reconciled = true
    f.state.control = '4'
    f.state.fail = false
    await f.call(await f.review())
    expect(f.order()[0]).toBe(mid(52))
    expect(f.mutations).toEqual(['attach', 'attach', 'label', 'order'])
  })
  it('holds a new or edited manual image and detects a race during staging', async () => {
    const f = fixture()
    f.approved.images.push(photo())
    const cmd = await f.review()
    f.manual.alt = 'Changed'
    await expect(f.call(cmd)).rejects.toThrow('SHOPIFY_MEDIA_CHANGED')
    f.state.stale = true
    await expect(f.call(await f.review())).rejects.toThrow(
      'SHOPIFY_MEDIA_CHANGED',
    )
    expect(f.mutations).toEqual([])
  })
  it('never adopts a changed managed file under the same ID', async () => {
    const f = fixture()
    await f.call(await f.review())
    f.s.media[0].image!.url = 'https://images.example/replaced.jpg'
    await expect(f.review()).rejects.toThrow('SHOPIFY_MEDIA_CHANGED')
  })
  it('requires separate exact confirmation and scope before detaching one managed link', async () => {
    const f = fixture()
    f.state.scope = 'write_products'
    await f.call(await f.review())
    const review = await f.review()
    const remove = { ...review, action: 'detach', confirmRemoval: mid(13) }
    expect(
      publishedCommand.safeParse({
        ...remove,
        tenantId: f.tenantId,
        itemId: f.itemId,
        confirmRemoval: [mid(13)],
      }).success,
    ).toBe(false)
    await expect(f.call({ ...review, action: 'detach' })).rejects.toThrow()
    await expect(f.call(remove)).rejects.toThrow('SHOPIFY_FILES_REQUIRED')
    f.state.scope += ',write_files'
    for (const id of [mid(99), mid(11), mid(12)])
      await expect(f.call({ ...remove, confirmRemoval: id })).rejects.toThrow(
        'SHOPIFY_MEDIA_REVIEW',
      )
    expect(f.mutations).toEqual(['order'])
    f.state.loseDetach = true
    await expect(f.call(remove)).rejects.toThrow()
    await f.call(remove)
    await f.call(remove)
    expect(f.mutations).toEqual(['order', 'detach'])
    expect(f.order()).toEqual([mid(12), mid(11), mid(99)])
  })
  it('binds an intent to one tenant and rejects copied evidence', async () => {
    const a = fixture(),
      b = fixture()
    const cmd = await a.review()
    await expect(b.call(cmd)).rejects.toThrow('SHOPIFY_MEDIA_CHANGED')
    await a.call(cmd)
    Object.assign(b.saved, a.saved)
    await expect(b.review()).rejects.toThrow()
    expect(b.mutations).toEqual([])
  })
  it('stops at the dispatch guard and allows only one writer at the same step', async () => {
    const f = fixture()
    const cmd = await f.review()
    f.state.deny = true
    await expect(f.call(cmd)).rejects.toThrow('SHOPIFY_MEDIA_CHANGED')
    expect(f.mutations).toEqual([])
    f.state.deny = false
    const concurrent = await Promise.allSettled([f.call(cmd), f.call(cmd)])
    expect(concurrent.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(f.mutations).toEqual(['order'])
  })
  it('stops after rollback during upload, then reconciles the same file', async () => {
    const f = fixture()
    f.approved.images.push(photo())
    const cmd = await f.review()
    f.state.interrupt = true
    await expect(f.call(cmd)).rejects.toThrow('SHOPIFY_MEDIA_DISABLED')
    expect(f.mutations).toEqual(['attach'])
    f.state.enabled = true
    await f.call(cmd)
    expect(f.s.uploads).toHaveLength(1)
  })
  it('holds a replacement made under the same media ID before first review', async () => {
    const f = fixture()
    f.s.media[3].image!.url = 'https://images.example/new.jpg'
    f.s.media[3].updatedAt = 'later'
    await expect(f.review()).rejects.toThrow('SHOPIFY_MEDIA_CHANGED')
    expect(f.mutations).toEqual([])
  })
  it('can acknowledge a manual edit after a lost attachment without duplicating', async () => {
    const f = fixture()
    f.approved.images.unshift(photo())
    f.state.lost = true
    await expect(f.call(await f.review())).rejects.toThrow(
      'SHOPIFY_CONNECTION_FAILED',
    )
    f.manual.alt = 'Changed by hand'
    await expect(f.call(await f.review())).rejects.toThrow(
      'SHOPIFY_MEDIA_CHANGED',
    )
    f.reconnect()
    f.state.control = '4'
    f.state.reconciled = true
    await f.call(await f.review())
    expect(f.manual.alt).toBe('Changed by hand')
    expect(f.mutations).toEqual(['attach', 'label', 'order'])
  })
  it('holds a changed file even when it still carries our temporary marker', async () => {
    const f = fixture()
    f.approved.images.unshift(photo())
    f.state.lost = true
    const cmd = await f.review()
    await expect(f.call(cmd)).rejects.toThrow('SHOPIFY_CONNECTION_FAILED')
    f.s.media.at(-1)!.image!.url = 'https://images.example/replaced.jpg'
    f.s.media.at(-1)!.updatedAt = 'later'
    await expect(f.call(cmd)).rejects.toThrow('SHOPIFY_MEDIA_REVIEW')
    expect(await f.call({ action: 'review' })).toMatchObject({
      verificationRequired: true,
      managed: [mid(51)],
    })
    expect(f.mutations).toEqual(['attach'])
    expect(f.order()[0]).toBe(mid(11))
  })
  it('holds a new unidentified image if a lost upload marker was edited', async () => {
    const f = fixture()
    f.approved.images.unshift(photo())
    f.state.lost = true
    await expect(f.call(await f.review())).rejects.toThrow(
      'SHOPIFY_CONNECTION_FAILED',
    )
    f.s.media.at(-1)!.alt = 'Edited after attachment'
    f.state.control = '4'
    f.state.reconciled = true
    await expect(f.call(await f.review())).rejects.toThrow(
      'SHOPIFY_MEDIA_REVIEW',
    )
    expect(f.mutations).toEqual(['attach'])
    expect(f.s.uploads).toHaveLength(1)
  })
  it('allows a new approval after a reconciled failed attachment is removed', async () => {
    const f = fixture()
    f.approved.images.unshift(photo())
    f.state.fail = true
    await expect(f.call(await f.review())).rejects.toThrow(
      'SHOPIFY_MEDIA_REVIEW',
    )
    f.s.media.pop()
    f.approved.images.shift()
    f.reconnect()
    await expect(f.call(await f.review())).rejects.toThrow(
      'SHOPIFY_MEDIA_REVIEW',
    )
    f.state.reconciled = true
    f.state.control = '4'
    await f.call(await f.review())
    expect(f.order()).toEqual([mid(12), mid(11), mid(99), mid(13)])
    expect(f.mutations).toEqual(['attach', 'order'])
  })
  it('acknowledges a completed detach when the final read failed', async () => {
    const f = fixture()
    f.approved.images = [f.original[0]]
    await f.call(await f.review())
    const cmd = {
      ...(await f.review()),
      action: 'detach',
      confirmRemoval: mid(13),
    }
    f.state.loseFinalRead = true
    await expect(f.call(cmd)).rejects.toThrow('SHOPIFY_CONNECTION_FAILED')
    await f.call(cmd)
    expect(f.mutations).toEqual(['detach'])
  })
  it('reuses attested legacy links and leaves unrelated media alone', async () => {
    const f = fixture()
    f.context.legacy = {
      status: 'managed',
      mediaGid: mid(11),
      photoId: f.original[0].photoId,
    }
    f.original[0].mediaGid = mid(11)
    f.approved.images = [f.original[0]]
    const pending = await f.call({ action: 'review' })
    if (!('pin' in pending) || !pending.pin)
      throw new Error('Operator verification missing')
    f.source.KOMISIO_SHOPIFY_VERIFIED_GALLERIES = pending.pin
    await f.call(await f.review())
    expect(f.mutations).toEqual([])
    expect(f.order()).toEqual([mid(11), mid(99), mid(12), mid(13)])
  })
})

const platform = vi.hoisted(() => vi.fn())
vi.mock('../../lib/platform/context', () => ({ platformContext: platform }))

describe('Published media route', () => {
  it('requires same-origin, MFA, active owner or admin and one explicit target', async () => {
    const { POST } =
      await import('../../app/api/integrations/shopify/media/route')
    const origin = 'https://app.example'
    const tenantId = randomUUID(),
      itemId = randomUUID()
    const request = (body: unknown, from = origin) =>
      POST(
        new Request(origin + '/api/integrations/shopify/media', {
          method: 'POST',
          headers: { origin: from },
          body: JSON.stringify(body),
        }),
      )
    const review = { tenantId, itemId, action: 'review' }
    const session = {
      active: { id: tenantId, role: 'owner' },
      client: { media: { context: { productGid: null }, approved: null } },
    }
    try {
      vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
      vi.stubEnv('KOMISIO_INTAKE_ENABLED', 'false')
      expect((await request(review)).status).toBe(404)
      vi.stubEnv('KOMISIO_INTAKE_ENABLED', 'true')
      expect((await request(review, 'https://foreign.example')).status).toBe(
        403,
      )
      expect(platform).not.toHaveBeenCalled()
      platform.mockResolvedValue({ ...session, mfaRequired: true })
      expect((await request(review)).status).toBe(401)
      platform.mockResolvedValue({
        ...session,
        active: { id: tenantId, role: 'staff' },
      })
      expect((await request(review)).status).toBe(403)
      platform.mockResolvedValue(session)
      expect(
        (await request({ ...review, tenantId: randomUUID() })).status,
      ).toBe(409)
      expect(
        (await request({ ...review, confirmRemoval: mid(11) })).status,
      ).toBe(400)
      expect((await request({ ...review, action: 'detach' })).status).toBe(400)
      const result = await request(review)
      expect(result.headers.get('cache-control')).toContain('no-store')
      expect(await result.json()).toEqual({ error: 'SHOPIFY_MEDIA_CHANGED' })
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
