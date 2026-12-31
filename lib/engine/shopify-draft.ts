import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { draftApi, type DraftProduct } from '../../extensions/shopify/drafts'
import {
  chooseLocation,
  findVariantBySku,
  listLocations,
  createProductImage,
  stageImageUpload,
  setProduct,
  productResult,
  type ProductPayload,
  ShopifyUserError,
  ShopifyImageRefused,
} from '../../extensions/shopify/products'
import { publishProduct } from '../../extensions/shopify/publications'
import { open, seal, sealedBox } from '../platform/credentials'
import { readApprovedShopifyWebCopy, readShopifyMedia } from './shopify-media'

const receipt = z.strictObject({
  marker: z.uuid(),
  selection: z.array(z.string()).min(1).max(20),
  ids: productResult.nullable(),
  media: z.array(z.string()).max(20),
  upload: z.uuid().nullable(),
  reorder: z.string().nullable(),
  activating: z.boolean(),
})
const checkpoint = z.object({
  step: z.number().int().nonnegative(),
  receipt: sealedBox.nullable(),
})

function hold(): never {
  throw new Error('SHOPIFY_DRAFT_HELD')
}
function pending(): never {
  throw new Error('SHOPIFY_DRAFT_PENDING')
}
function equal(a: string[], b: string[]) {
  return a.length === b.length && a.every((v, i) => v === b[i])
}
async function waitFor<T>(check: () => Promise<T | null>): Promise<T> {
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 300 * i))
    const result = await check()
    if (result !== null) return result
  }
  return pending()
}

type Writer = {
  client: SupabaseClient
  source: Record<string, string | undefined>
  tenantId: string
  itemId: string
  exportId: string
  payload: ProductPayload
  row: { shopDomain: string; control: string; revision: string }
  accessToken: string
  dispatch: typeof fetch
}

// Persist an intent first. Only the writer that wins that step can send it.
// A lost response leaves the next invocation in read-back mode.
export async function publishReviewedDraft(w: Writer) {
  const {
    client,
    tenantId,
    itemId,
    exportId,
    row,
    payload,
    accessToken: token,
  } = w
  const shop = row.shopDomain
  const { approved, context } = await readShopifyMedia(client, tenantId, itemId)
  if (
    !approved ||
    context.productGid ||
    context.legacy.status !== 'none' ||
    context.connectionRevision !== row.revision ||
    approved.images.some((i) => i.mediaGid !== null)
  )
    throw new Error('SHOPIFY_MEDIA_CHANGED')
  const requestId = approved.requestId
  const selection = approved.images.map(
    (i) => i.photoId + '/' + i.derivative.sha256,
  )
  const purpose = (step: number) =>
    ['shopify-draft', tenantId, itemId, exportId, step].join('/')
  async function journal(
    expected: number | null,
    next: z.infer<typeof receipt> | null = null,
  ) {
    const r = await client.rpc('shopify_draft_step', {
      p_tenant: tenantId,
      p_export: exportId,
      p_approval: requestId,
      p_control: row.control,
      p_revision: row.revision,
      p_expected: expected,
      p_receipt:
        next && expected !== null
          ? seal(purpose(expected + 1), next, w.source)
          : null,
    })
    if (r.error) {
      if (
        [
          'SHOPIFY_DRAFT_BUSY',
          'SHOPIFY_MEDIA_CHANGED',
          'SHOPIFY_PAUSED',
        ].includes(r.error.message)
      )
        throw new Error(r.error.message)
      return hold()
    }
    return checkpoint.parse(r.data)
  }
  const prior = await journal(null)
  let step = prior.step
  const state = receipt.parse(
    step === 0
      ? {
          marker: randomUUID(),
          selection,
          ids: null,
          media: [],
          upload: null,
          reorder: null,
          activating: false,
        }
      : open(purpose(step), prior.receipt, w.source),
  )
  // Reapproval of identical web copies is safe after a token refresh. A
  // different selection cannot inherit a pending media claim.
  if (!equal(state.selection, selection)) return hold()
  async function save() {
    const result = await journal(step, state)
    if (result.step !== step + 1) return hold()
    step = result.step
  }
  const http: typeof fetch = async (input, init) => {
    await journal(step)
    return w.dispatch(input, init)
  }
  const api = draftApi(shop, token, http)
  const read = async () => {
    const listing = await api.read(state.marker, state.ids?.productGid ?? null)
    if (!listing) return pending()
    const variant = listing.variants.nodes[0]
    if (
      listing.marker?.value !== state.marker ||
      variant.sku !== payload.sku ||
      !variant.inventoryItem.tracked ||
      variant.inventoryQuantity !== payload.quantity ||
      (state.ids &&
        (listing.id !== state.ids.productGid ||
          variant.id !== state.ids.variantGid ||
          variant.inventoryItem.id !== state.ids.inventoryItemGid)) ||
      (listing.status !== 'DRAFT' && !state.activating)
    )
      return hold()
    return listing
  }
  if (!step) {
    const places = await listLocations(shop, token, http)
    const place = payload.syncSettings
      ? places.find(
          (p) => p.isActive && p.id === payload.syncSettings!.locationId,
        )
      : chooseLocation(places)
    if (!place || (await findVariantBySku(shop, token, payload.sku, http)))
      return hold()
    await save()
    try {
      state.ids = await setProduct(
        shop,
        token,
        payload,
        place.id,
        null,
        http,
        null,
        state.marker,
      )
    } catch (error) {
      if (error instanceof ShopifyUserError) return hold()
      return pending()
    }
    await save()
  }
  let listing = await read()
  if (!state.ids) {
    // The create response was lost. Trust only our unpredictable marker,
    // the single expected variant and the original tracked inventory.
    const variant = listing.variants.nodes[0]
    state.ids = {
      productGid: listing.id,
      variantGid: variant.id,
      inventoryItemGid: variant.inventoryItem.id,
    }
    await save()
  }
  const ids = state.ids
  if (state.upload) {
    const matches = listing.media.nodes.filter((m) => m.alt === state.upload)
    if (!matches.length) return pending()
    if (matches.length !== 1 || state.media.includes(matches[0].id))
      return hold()
    state.media.push(matches[0].id)
    state.upload = null
    await save()
  }
  const checkMedia = (p: DraftProduct) => {
    const nodes = p.media.nodes
    if (
      new Set(state.media).size !== state.media.length ||
      nodes.some((m) => !state.media.includes(m.id))
    )
      return hold()
    if (
      nodes.length !== state.media.length ||
      state.media.some((id) => !nodes.some((m) => m.id === id))
    )
      return pending()
  }
  checkMedia(listing)
  if (!state.activating) {
    for (const image of approved.images.slice(state.media.length)) {
      const bytes = await readApprovedShopifyWebCopy(client, {
        tenantId,
        itemId,
        photoId: image.photoId,
        requestId: approved.requestId,
        version: approved.version,
      })
      const marker = randomUUID()
      const url = await stageImageUpload(
        shop,
        token,
        marker + '.jpg',
        bytes,
        http,
      )
      state.upload = marker
      await save()
      try {
        const id = await createProductImage(
          shop,
          token,
          ids.productGid,
          url,
          marker,
          http,
        )
        state.media.push(id)
      } catch (error) {
        if (error instanceof ShopifyImageRefused) {
          state.upload = null
          await save()
        }
        throw error
      }
      state.upload = null
      await save()
    }
  }
  if (state.media.length !== selection.length) return hold()
  const ready = async () => {
    const p = await read()
    checkMedia(p)
    if (p.media.nodes.some((m) => m.status === 'FAILED')) return hold()
    return p.media.nodes.every((m) => m.status === 'READY' && m.image)
      ? p
      : null
  }
  listing = await waitFor(ready)
  const order = (p: DraftProduct) => p.media.nodes.map((m) => m.id)
  const labels = state.media.map((id) => ({ id, alt: payload.title }))
  if (!state.activating) {
    if (listing.media.nodes.some((m) => m.alt !== payload.title))
      await api.updateLabels(ids.productGid, labels)
    if (state.reorder === 'unknown') return hold()
    if (!state.reorder && !equal(order(listing), state.media)) {
      state.reorder = 'unknown'
      await save()
      state.reorder = await api.reorder(
        ids.productGid,
        state.media,
        order(listing),
      )
      await save()
    }
    if (state.reorder) {
      const job = state.reorder
      await waitFor(async () => ((await api.done(job)) ? true : null))
    }
  }
  const verified = async () => {
    const p = await ready()
    if (
      !p ||
      !equal(order(p), state.media) ||
      p.media.nodes.some((m) => m.alt !== payload.title)
    )
      return null
    return p
  }
  listing = await waitFor(verified)
  if (listing.status === 'DRAFT') {
    state.activating = true
    await save()
    await api.activate(ids.productGid)
    listing = await waitFor(verified)
  }
  if (listing.status !== 'ACTIVE') return pending()
  const cfg = payload.syncSettings
  if (cfg) {
    const channels = [cfg.webPublicationId, cfg.posPublicationId].filter(
      (id): id is string => !!id,
    )
    if (channels.length)
      await publishProduct(shop, token, ids.productGid, channels, http)
  }
  await journal(step)
  return ids
}
