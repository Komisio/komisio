import {
  shopifyQueue,
  StaleQueueClaim,
  queuePage,
} from '../../lib/engine/shopify-queue'
import * as published from '../../lib/engine/shopify-published'
import { randomUUID } from 'node:crypto'
import { describe, it, expect, vi, afterEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { seal } from '../../lib/platform/credentials'
import {
  syncShopifyListing,
  listingHtml,
} from '../../lib/engine/shopify-listing'
import {
  listingCommand,
  type Choices,
  type ListingReview,
} from '../../lib/engine/shopify-listing-types'

function fixture() {
  const tenantId = randomUUID(),
    itemId = randomUUID(),
    activation = randomUUID(),
    exportId = randomUUID(),
    marker = randomUUID()
  const shop = 'fixture.myshopify.com'
  const product = 'gid://shopify/Product/1',
    variant = 'gid://shopify/ProductVariant/2',
    sku = 'K-' + itemId
  const env = {
    KOMISIO_CREDENTIAL_KEY: 'ba'.repeat(32),
    SHOPIFY_CLIENT_ID: 'synthetic',
    SHOPIFY_CLIENT_SECRET: 'fixture',
    SHOPIFY_PILOT_TENANT_ID: tenantId,
  }
  const cipher = seal(
    'shopify-connection',
    { accessToken: 'fixture', refreshToken: null },
    env,
  )
  const proof = {
    step: 1,
    receipt: seal(
      ['shopify-draft', tenantId, itemId, exportId, 1].join('/'),
      {
        marker,
        selection: ['sample'],
        ids: {
          productGid: product,
          variantGid: variant,
          inventoryItemGid: null,
        },
        media: ['gid://shopify/MediaImage/3'],
        upload: null,
        reorder: null,
        activating: true,
        completed: true,
      },
      env,
    ),
  }
  const actor = randomUUID()
  const common = { activation, version: 1, language: 'de', gallery: 2 }
  const binding = {
    ...common,
    actor,
    shop,
    revision: '1',
    control: '1',
    product,
    variant,
    sku,
    exportId,
  }
  const target = { ...common, tenantId, itemId }
  const local = {
    title: 'Blauer Mantel',
    description: 'Blau & Grau\nKurz',
    tags: ['Neu', 'wolle'],
    brand: 'Synthetic',
    size: 'M',
    condition: 'Gut',
    material: 'Wolle',
    seoTitle: 'Mantel',
    seoDescription: 'Kurz',
  }
  const state = {
    ...common,
    listingLanguage: 'de',
    fallback: 'sv',
    galleryRevision: 2,
    photoIds: [],
    documents: { de: local, sv: { title: 'Private fallback' } },
  }
  const remote = {
    id: product,
    marker: { value: marker },
    status: 'ACTIVE',
    updatedAt: 'first',
    variants: { nodes: [{ id: variant, sku }] },
    title: 'Manual title',
    descriptionHtml: '<p><b>External</b></p>',
    tags: ['Wolle', 'External'],
    vendor: 'Manual',
    size: {
      value: 'L',
      type: 'single_line_text_field',
      compareDigest: 'original',
    },
    material: null,
    condition: null,
    seo: { title: 'Old', description: 'Keep' },
    price: 91,
    stock: 4,
    media: ['original'],
    extra: 'external',
  }
  let step = 0,
    receipt: unknown = null
  const flags = {
    paused: false,
    reconciled: false,
    missing: false,
    loseReply: false,
    failRead: false,
    ignore: false,
    mutateSide: false,
    changeType: false,
    changeDigest: false,
    wrongType: false,
    reject: false,
    failAtRead: 0,
  }
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (args.p_tenant !== tenantId) throw new Error('FORBIDDEN')
    if (name === 'tenant_role') return { data: 'owner' }
    if (name === 'read_shopify_connection')
      return {
        data: {
          shopDomain: shop,
          shopName: 'Synthetic',
          currency: 'SEK',
          cipher,
          scope: 'write_products',
          expiresAt: null,
          revision: binding.revision,
          control: binding.control,
          reviewed: true,
        },
      }
    if (args.p_item !== itemId) throw new Error('FORBIDDEN')
    if (name === 'storefront_draft') {
      const {
        version,
        activation,
        listingLanguage,
        fallback,
        galleryRevision,
        photoIds,
        documents,
      } = state
      return {
        data: {
          version,
          activation,
          listingLanguage,
          fallback,
          galleryRevision,
          photoIds,
          documents,
        },
      }
    }
    if (name !== 'shopify_listing_step') throw new Error('Unexpected RPC')
    if (flags.paused) return { error: { message: 'SHOPIFY_PAUSED' } }
    if (args.p_expected !== null && args.p_expected !== step)
      return { error: { message: 'SHOPIFY_LISTING_CHANGED' } }
    if (args.p_receipt) {
      step++
      receipt = args.p_receipt
    }
    return {
      data: { binding, step, proof, receipt, reconciled: flags.reconciled },
    }
  }
  let reads = 0
  const writes: Record<string, unknown>[] = []
  const response = (data: unknown) => Response.json({ data })
  const http = vi.fn<typeof fetch>(async (_url, init) => {
    const { query, variables } = JSON.parse(String(init?.body))
    if (query.includes('query ListingFields')) {
      if (++reads === flags.failAtRead) throw new Error('preflight failed')
      if (flags.failRead && writes.length) {
        flags.failRead = false
        throw new Error('interrupted')
      }
      return response({ product: flags.missing ? null : remote })
    }
    writes.push(variables)
    if (variables.product) {
      const { id, ...patch } = variables.product
      expect(id).toBe(product)
      expect(Object.keys(patch)).toHaveLength(1)
      if (!flags.ignore) {
        if (patch.seo)
          remote.seo = { title: null, description: null, ...patch.seo }
        else Object.assign(remote, patch)
      }
      if (flags.changeType) remote.size.type = 'multi_line_text_field'
      if (flags.changeDigest) remote.size.compareDigest = 'remote change'
      if (flags.mutateSide) remote.vendor = 'Changed in parallel'
      if (flags.loseReply) {
        flags.loseReply = false
        throw new Error('lost')
      }
      return response({ productUpdate: { product: { id }, userErrors: [] } })
    }
    if (variables.tags) {
      remote.tags.push(...variables.tags)
      return response({ tagsAdd: { node: { id: product }, userErrors: [] } })
    }
    if (variables.input) {
      const { key, namespace, type, value, compareDigest } = variables.input[0]
      expect(namespace).toBe('komisio')
      expect(key).toBe('listing_size')
      expect(compareDigest).toBe(remote.size.compareDigest)
      if (flags.reject)
        return response({
          metafieldsSet: {
            metafields: [],
            userErrors: [{ message: 'changed' }],
          },
        })
      remote.size = {
        type: flags.wrongType ? 'multi_line_text_field' : type,
        value,
        compareDigest: 'new',
      }
      return response({
        metafieldsSet: { metafields: [{ namespace, key }], userErrors: [] },
      })
    }
    throw new Error('Unexpected mutation')
  })
  const client = { rpc } as unknown as SupabaseClient
  const call = (cmd: object) =>
    syncShopifyListing(client, { ...target, ...cmd }, env, http)
  const review = () => call({ action: 'review' })
  const apply = (r: ListingReview, choices: Choices) =>
    call({ action: 'apply', review: r.review, choices })
  return {
    env,
    target,
    binding,
    flags,
    state,
    remote,
    local,
    writes,
    review,
    apply,
    call,
    http,
    client,
  }
}
describe('Shopify field review', () => {
  it('escapes HTML, including pasted entities and blank lines', () => {
    expect(listingHtml('<i>&amp;</i>\n\nOK')).toBe(
      '<p>&lt;i&gt;&amp;amp;&lt;/i&gt;</p><p><br></p><p>OK</p>',
    )
  })
  it('displays both sides, confirms only specified changes and never writes when keeping remote', async () => {
    const f = fixture(),
      r = await f.review()
    expect(r.rows.find((x) => x.field === 'description')).toMatchObject({
      current: f.remote.descriptionHtml,
      proposed: '<p>Blau &amp; Grau</p><p>Kurz</p>',
      conflict: true,
    })
    const kept = await f.apply(r, { title: 'keep' })
    expect(f.writes).toHaveLength(0)
    expect(f.remote.title).toBe('Manual title')
    expect(kept.rows.find((x) => x.field === 'title')?.conflict).toBe(false)
    f.remote.title = 'Another edit'
    expect(
      (await f.review()).rows.find((x) => x.field === 'title')?.competing,
    ).toBe(false)
    f.local.title = 'Local edit'
    expect(
      (await f.review()).rows.find((x) => x.field === 'title')?.competing,
    ).toBe(true)
    expect(
      (await f.review()).rows.find((x) => x.field === 'title')?.conflict,
    ).toBe(true)
  })
  it('updates SEO only and preserves all unrelated data', async () => {
    const f = fixture(),
      original = structuredClone(f.remote)
    const result = await f.apply(await f.review(), { seoTitle: 'write' })
    expect(f.writes).toEqual([
      {
        product: {
          id: f.remote.id,
          seo: { title: 'Mantel', description: 'Keep' },
        },
      },
    ])
    expect(f.remote).toEqual({
      ...original,
      seo: { ...original.seo, title: 'Mantel' },
    })
    expect(result.rows.map((r) => r.field)).not.toContain('seoTitle')
  })
  it('preserves the reviewed SEO title on a description-only edit', async () => {
    const f = fixture()
    await f.apply(await f.review(), { seoDescription: 'write' })
    expect(f.remote.seo).toEqual({ title: 'Old', description: 'Kurz' })
  })
  it('adds only missing tags and checks the named attribute digest', async () => {
    const f = fixture()
    await f.apply(await f.review(), { tags: 'write', size: 'write' })
    expect(f.writes[1]).toEqual({ id: f.remote.id, tags: ['Neu'] })
    expect(f.remote.tags).toEqual(['Wolle', 'External', 'Neu'])
    expect(f.remote.size.value).toBe('M')
    expect(f.remote.extra).toBe('external')
  })
  it('refuses incompatible remote attribute types even on a crafted choice', async () => {
    const f = fixture()
    f.remote.size.type = 'json'
    const r = await f.review()
    expect(r.rows.find((x) => x.field === 'size')?.locked).toBe(true)
    await expect(f.apply(r, { size: 'write' })).rejects.toThrow()
    expect(f.writes).toHaveLength(0)
  })
  it('refuses stale remote, draft, actor or connection and never reuses a review', async () => {
    for (const key of ['remote', 'draft', 'actor', 'connection']) {
      const f = fixture(),
        r = await f.review()
      if (key === 'remote') f.remote.descriptionHtml = 'Changed'
      if (key === 'draft') f.state.version++
      if (key === 'actor') f.binding.actor = randomUUID()
      if (key === 'connection') f.binding.control = '2'
      await expect(f.apply(r, { title: 'write' })).rejects.toThrow()
      expect(f.writes).toHaveLength(0)
    }
  })
  it('does not recreate a removed listing or adopt another listing by SKU', async () => {
    const f = fixture(),
      r = await f.review()
    f.flags.missing = true
    await expect(f.apply(r, { title: 'write' })).rejects.toThrow(
      'SHOPIFY_LISTING_MISSING',
    )
    f.flags.missing = false
    f.remote.marker.value = randomUUID()
    await expect(f.review()).rejects.toThrow('SHOPIFY_LISTING_UNVERIFIED')
    expect(f.writes).toHaveLength(0)
  })
  it.each(['loseReply', 'failRead'] as const)(
    'recovers partial success after %s without repeating the write',
    async (flag) => {
      const f = fixture(),
        r = await f.review()
      f.flags[flag] = true
      await expect(
        f.apply(r, { title: 'write', description: 'write' }),
      ).rejects.toThrow()
      await expect(f.apply(r, { title: 'write' })).rejects.toThrow()
      const next = await f.review()
      expect(next.rows.some((v) => v.field === 'title')).toBe(false)
      await f.apply(next, { description: 'write' })
      expect(f.writes).toHaveLength(2)
      expect(f.remote.descriptionHtml).toBe('<p>Blau &amp; Grau</p><p>Kurz</p>')
    },
  )
  it('requires reconciliation if the success response does not match read-back', async () => {
    const f = fixture()
    f.flags.ignore = true
    await expect(f.apply(await f.review(), { title: 'write' })).rejects.toThrow(
      'SHOPIFY_LISTING_PENDING',
    )
    await expect(f.review()).rejects.toThrow('SHOPIFY_LISTING_PENDING')
    f.flags.reconciled = true
    expect((await f.review()).rows.some((x) => x.field === 'title')).toBe(true)
    expect(f.writes).toHaveLength(1)
  })
  it('stops remaining changes after a simultaneous Shopify edit', async () => {
    const f = fixture()
    f.flags.mutateSide = true
    await expect(
      f.apply(await f.review(), { title: 'write', brand: 'write' }),
    ).rejects.toThrow()
    expect(f.remote.vendor).toBe('Changed in parallel')
    expect(f.writes).toHaveLength(1)
  })
  it.each(['changeType', 'changeDigest'] as const)(
    'rejects a later attribute with a changed %s',
    async (flag) => {
      const f = fixture()
      f.flags[flag] = true
      await expect(
        f.apply(await f.review(), { title: 'write', size: 'write' }),
      ).rejects.toThrow('SHOPIFY_LISTING_CHANGED')
      expect(f.writes).toHaveLength(1)
    },
  )
  it('refuses incorrect attribute types during confirmation and recovery', async () => {
    const f = fixture()
    f.flags.wrongType = true
    await expect(f.apply(await f.review(), { size: 'write' })).rejects.toThrow(
      'SHOPIFY_LISTING_PENDING',
    )
    await expect(f.review()).rejects.toThrow('SHOPIFY_LISTING_PENDING')
    expect(f.writes).toHaveLength(1)
  })
  it('allows fresh comparison after preflight interruption without sending a mutation', async () => {
    const f = fixture()
    const r = await f.review()
    f.flags.failAtRead = 3
    await expect(f.apply(r, { title: 'write' })).rejects.toThrow()
    expect((await f.review()).review).toBe(r.review)
    expect(f.writes).toHaveLength(0)
  })
  it('allows a new review after a rejected atomic write without resending it', async () => {
    const f = fixture()
    const r = await f.review()
    f.flags.reject = true
    await expect(f.apply(r, { size: 'write' })).rejects.toThrow(
      'SHOPIFY_LISTING_CHANGED',
    )
    expect((await f.review()).review).not.toBe(r.review)
    expect(f.writes).toHaveLength(1)
  })
  it('allows only one concurrent dispatch on the same step', async () => {
    const f = fixture(),
      r = await f.review()
    const result = await Promise.allSettled([
      f.apply(r, { title: 'write' }),
      f.apply(r, { title: 'write' }),
    ])
    expect(result.filter((v) => v.status === 'fulfilled')).toHaveLength(1)
    expect(f.writes).toHaveLength(1)
  })
  it('isolates stores, respects pause and rejects other fields', async () => {
    const f = fixture()
    await expect(
      f.call({ action: 'review', tenantId: randomUUID() }),
    ).rejects.toThrow()
    f.flags.paused = true
    await expect(f.review()).rejects.toThrow('SHOPIFY_PAUSED')
    expect(f.http).not.toHaveBeenCalled()
    for (const choices of [
      { inventory: 'write' },
      { price: 'write' },
      { images: 'write' },
      {},
    ])
      expect(
        listingCommand.safeParse({
          ...f.target,
          action: 'apply',
          review: 'a'.repeat(64),
          choices,
        }).success,
      ).toBe(false)
  })
})

const platform = vi.hoisted(() => vi.fn())
vi.mock('../../lib/platform/context', () => ({ platformContext: platform }))
it('fences the listing route by origin, active store, support, role, identity and item', async () => {
  const { POST } =
    await import('../../app/api/items/[id]/storefront/shopify/route')
  const f = fixture()
  const { tenantId, itemId } = f.target
  const origin = 'https://app.example'
  const ctx = {
    client: f.client,
    user: { email_confirmed_at: 'confirmed', app_metadata: {} },
    active: { id: tenantId, role: 'admin' },
  }
  const post = (id: string = itemId, from = origin) =>
    POST(
      new Request(origin + '/api/items/' + id + '/storefront/shopify', {
        method: 'POST',
        headers: { origin: from },
        body: JSON.stringify({ ...f.target, action: 'review' }),
      }),
      { params: Promise.resolve({ id }) },
    )
  try {
    vi.stubGlobal('fetch', f.http)
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
    vi.stubEnv('KOMISIO_INTAKE_ENABLED', 'true')
    expect((await post(itemId, 'https://foreign.example')).status).toBe(403)
    platform.mockResolvedValueOnce({ ...ctx, mfaRequired: true })
    expect((await post()).status).toBe(401)
    platform.mockResolvedValueOnce({ ...ctx, support: {} })
    expect((await post()).status).toBe(403)
    platform.mockResolvedValueOnce({
      ...ctx,
      active: { id: tenantId, role: 'staff' },
    })
    expect((await post()).status).toBe(403)
    platform.mockResolvedValueOnce({
      ...ctx,
      active: { id: randomUUID(), role: 'owner' },
    })
    expect((await post()).status).toBe(409)
    platform.mockResolvedValue(ctx)
    expect((await post(randomUUID())).status).toBe(400)
    expect(f.http).not.toHaveBeenCalled()
    f.flags.paused = true
    expect(await (await post()).json()).toEqual({ error: 'SHOPIFY_PAUSED' })
    expect(f.http).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})

describe('approved listing queue', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })
  function queued() {
    const f = fixture()
    const picture = 'gid://shopify/MediaImage/3'
    const gallery = {
      approvalId: randomUUID(),
      mediaStep: 1,
      review: 'a'.repeat(64),
      product: f.remote.id,
      canDetach: false,
      pending: false,
      pendingRemoval: null,
      remoteChanged: false,
      order: [picture],
      desired: [picture],
      removable: [],
    }
    vi.spyOn(published, 'publishedShopifyMedia').mockImplementation(
      async () => gallery,
    )
    let receipt: unknown = null,
      step = 0,
      state: string | null = null
    const flags = {
      throttle: 0,
      requests: 0,
      stop: false,
      lose: false,
      replace: false,
      tamper: false,
    }
    const http: typeof fetch = async (url, init) => {
      const { query } = JSON.parse(String(init?.body))
      if (query.includes('mutation') && ++flags.requests === flags.throttle)
        return new Response(null, { status: 429 })
      const reply = await f.http(url, init)
      if (flags.lose && query.includes('mutation')) {
        flags.lose = false
        throw new Error('dropped')
      }
      return reply
    }
    const client = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (name === 'shopify_queue_page')
          return {
            data: [
              {
                itemId: f.target.itemId,
                step,
                version: 1,
                title: 'Fixture',
                reason: null,
                state,
                mine: true,
                author: f.binding.actor,
                evidence: flags.tamper ? null : receipt,
              },
            ],
          }
        if (name === 'shopify_queue_intent') {
          expect(args.p_queue).toBe(step)
          if (flags.replace)
            return { error: { message: 'SHOPIFY_MEDIA_CHANGED' } }
          return f.client.rpc('shopify_listing_step', args)
        }
        if (name !== 'shopify_queue_step') return f.client.rpc(name, args)
        if (
          args.p_expected !== step ||
          (flags.stop && args.p_action === 'check')
        )
          return { error: { message: 'SHOPIFY_QUEUE_CHANGED' } }
        if (args.p_action === 'read')
          return {
            data: {
              step,
              state,
              actor: f.binding.actor,
              receipt,
              busy: state === 'running',
            },
          }
        if (args.p_action !== 'check') {
          step++
          state = String(args.p_action)
          receipt = args.p_receipt
        }
        return { data: { step } }
      },
    } as unknown as SupabaseClient
    const command = (action: string, extras: object = {}) =>
      shopifyQueue(
        client,
        {
          tenantId: f.target.tenantId,
          itemId: f.target.itemId,
          step,
          action,
          ...(action === 'compare' ? { version: 1 } : {}),
          ...extras,
        },
        f.env,
        http,
      )
    const approve = async () => {
      const r = await command('compare')
      if (!('review' in r) || !r.rows) throw new Error('comparison failed')
      return command('approve', {
        review: r.review,
        choices: Object.fromEntries(
          r.rows.map(({ field }) => [
            field,
            ['title', 'description'].includes(field) ? 'write' : 'keep',
          ]),
        ),
      })
    }
    const page = async (filter = 'all') =>
      shopifyQueue(
        client,
        {
          tenantId: f.target.tenantId,
          action: 'page',
          filter,
          after: null,
        },
        f.env,
        http,
      )
    return { f, gallery, flags, command, approve, page }
  }
  it('requires an explicit choice on every difference and refuses a changed comparison', async () => {
    const q = queued()
    const r = await q.command('compare')
    if (!('review' in r)) throw new Error('comparison failed')
    expect(
      await q.command('approve', {
        review: r.review,
        choices: { title: 'write' },
      }),
    ).toMatchObject({ error: 'changed' })
    q.f.remote.title = 'Elsewhere'
    expect(
      await q.command('approve', {
        review: r.review,
        choices: { title: 'write' },
      }),
    ).toMatchObject({ error: 'changed' })
    expect(q.f.writes).toHaveLength(0)
  })
  it('resumes throttled commands without repeating completed fields or touching kept values', async () => {
    const q = queued()
    await q.approve()
    q.flags.throttle = 2
    expect(await q.command('run')).toMatchObject({ state: 'retry' })
    expect(q.f.writes).toHaveLength(1)
    const other = queued()
    await other.approve()
    expect(await other.command('run')).toMatchObject({ state: 'done' })
    vi.spyOn(published, 'publishedShopifyMedia').mockImplementation(
      async () => q.gallery,
    )
    expect(await q.command('run')).toMatchObject({ state: 'done' })
    expect(q.f.writes).toHaveLength(2)
    expect(q.f.remote.title).toBe(q.f.local.title)
    expect(q.f.remote.vendor).toBe('Manual')
    await expect(q.command('run')).rejects.toThrow()
  })
  it('invalidates an otherwise identical comparison on cancellation', async () => {
    const q = queued()
    const r = await q.command('compare')
    if (!('review' in r) || !r.rows) throw new Error('comparison failed')
    const choices = Object.fromEntries(
      r.rows.map((x) => [x.field, x.field === 'title' ? 'write' : 'keep']),
    )
    await q.approve()
    await q.command('cancel')
    expect(
      await q.command('approve', { review: r.review, choices }),
    ).toMatchObject({ error: 'changed' })
    expect(q.f.writes).toHaveLength(0)
  })
  it('does not reapply a confirmed field reverted in Shopify', async () => {
    const q = queued()
    await q.approve()
    q.flags.throttle = 2
    await q.command('run')
    q.f.remote.title = 'Manual title'
    expect(await q.command('run')).toMatchObject({ state: 'held' })
    expect(q.f.writes).toHaveLength(1)
  })
  it('holds a new gallery order and incomplete drafts', async () => {
    const q = queued()
    // Saved storefront documents omit incomplete fields. Empty strings are invalid.
    Reflect.deleteProperty(q.f.local, 'description')
    expect(await q.command('compare')).toMatchObject({ error: 'incomplete' })
    q.f.local.description = 'Text'
    await q.approve()
    q.gallery.order.reverse()
    q.gallery.order.unshift('gid://shopify/MediaImage/6')
    expect(await q.command('run')).toMatchObject({
      state: 'held',
      reason: 'media',
    })
    expect(q.f.writes).toHaveLength(0)
  })
  it('does not release another actor or a cancelled approval', async () => {
    const q = queued()
    await q.approve()
    const actor = q.f.binding.actor
    q.f.binding.actor = randomUUID()
    await expect(q.command('run')).rejects.toThrow()
    q.f.binding.actor = actor
    await q.command('cancel')
    await expect(q.command('run')).rejects.toThrow()
    expect(q.f.writes).toHaveLength(0)
  })
  it.each(['version', 'remote', 'control', 'gallery', 'gate'])(
    'holds changed %s before the first write',
    async (which) => {
      const q = queued()
      await q.approve()
      if (which === 'version') q.f.state.version++
      if (which === 'remote') q.f.remote.vendor = 'Changed'
      if (which === 'control') q.f.binding.control = '3'
      if (which === 'gallery') q.gallery.review = 'b'.repeat(64)
      if (which === 'gate') q.flags.stop = true
      expect(await q.command('run')).toMatchObject({ state: 'held' })
      expect(q.f.writes).toHaveLength(0)
    },
  )
  it('checks evidence before showing approved and verified work and strips the proof', async () => {
    const q = queued()
    await q.approve()
    expect(await q.page()).toMatchObject({ rows: [{ state: 'approved' }] })
    q.flags.tamper = true
    expect(await q.page()).toMatchObject({ rows: [{ state: 'held' }] })
    q.flags.tamper = false
    await q.command('run')
    const result = await q.page()
    expect(result).toMatchObject({ rows: [{ state: 'done' }] })
    expect(await q.page('held')).toMatchObject({ rows: [] })
    expect(JSON.stringify(result)).not.toMatch(/evidence|author|receipt/)
    q.flags.tamper = true
    expect(await q.page('done')).toMatchObject({ rows: [] })
    expect(await q.page('held')).toMatchObject({
      rows: [{ state: 'held', reason: 'uncertain' }],
    })
  })
  it('rejects a stale displayed version and identifies a pre-claim cancellation', async () => {
    const q = queued()
    expect(await q.command('compare', { version: 2 })).toMatchObject({
      error: 'changed',
    })
    await q.approve()
    await q.command('cancel')
    await expect(q.command('run', { step: 1 })).rejects.toBeInstanceOf(
      StaleQueueClaim,
    )
    expect(q.f.writes).toHaveLength(0)
  })
  it('checks the media approval together with intent, not just before comparison', async () => {
    const q = queued()
    await q.approve()
    q.flags.replace = true
    expect(await q.command('run')).toMatchObject({ state: 'held' })
    expect(q.f.writes).toHaveLength(0)
  })
  it('does not consume the lookahead when the held filter skips one item', async () => {
    const rows = Array.from({ length: 22 }, (_, index) => ({
      itemId: randomUUID(),
      step: 0,
      version: 1,
      title: null,
      mine: false,
      reason: index ? 'incomplete' : null,
      state: index ? 'held' : 'waiting',
    }))
    const client = {
      rpc: async (_: string, { p_after }: { p_after: string | null }) => {
        const at = rows.findIndex((r) => r.itemId === p_after) + 1
        return { data: rows.slice(at, at + 21) }
      },
    } as unknown as SupabaseClient
    const tenant = randomUUID()
    const first = await queuePage(client, tenant, null, 'held')
    expect(first?.rows.length).toBeLessThanOrEqual(20)
    expect(first?.next).toBeTruthy()
    const second = await queuePage(client, tenant, first!.next, 'held')
    expect([...first!.rows, ...second!.rows]).toEqual(rows.slice(1))
    expect(second?.next).toBeNull()
  })
  it('never retries a lost reply as a throttle', async () => {
    const q = queued()
    await q.approve()
    q.flags.lose = true
    expect(await q.command('run')).toMatchObject({
      state: 'held',
      reason: 'uncertain',
    })
    await expect(q.command('run')).rejects.toThrow()
    expect(q.f.writes).toHaveLength(1)
  })
  it('allows only one claim for concurrent requests', async () => {
    const q = queued()
    await q.approve()
    const results = await Promise.allSettled([
      q.command('run'),
      q.command('run'),
    ])
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(q.f.writes).toHaveLength(2)
  })
})
