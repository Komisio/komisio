import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { ShopifyDispatchRefused } from '../../extensions/shopify/auth'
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

import { snapshot } from './shopify-published-state'

const receipt = z.strictObject({
  marker: z.uuid(),
  selection: z.array(z.string()).min(1).max(20),
  ids: productResult.nullable(),
  media: z.array(z.string()).max(20),
  upload: z.uuid().nullable(),
  reorder: z.string().nullable(),
  activating: z.boolean(),
  failed: z.array(z.string()).default([]),
  refused: z.boolean().default(false),
  completed: z.boolean().default(false),
  fingerprints: z.array(z.string().length(64)).max(20).optional(),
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
  transport: typeof fetch
}

export function verifiedDraftProof(
  tenant: string,
  item: string,
  id: string,
  gid: string | null,
  proof: unknown,
  source: Record<string, string | undefined>,
) {
  try {
    const p = checkpoint.parse(proof)
    const context = [
      'shopify-draft',
      tenant.toLowerCase(),
      item.toLowerCase(),
      id,
      p.step,
    ].join('/')
    const value = receipt.parse(open(context, p.receipt, source))
    if (
      value.completed &&
      value.activating &&
      value.ids?.productGid === gid &&
      !value.upload &&
      value.media.length === value.selection.length &&
      value.media.every(Boolean)
    )
      return value
  } catch {
    /* Unverified claims never authorize a completed publication. */
  }
  return null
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
  // The intent and authorization are one transaction immediately before
  // dispatch. No second credential read can outlive that decision.
  const guarded =
    (intent: boolean): typeof fetch =>
    async (input, init) => {
      try {
        if (intent) await save()
        else await journal(step)
      } catch (error) {
        throw new ShopifyDispatchRefused(
          error instanceof Error ? error.message : 'SHOPIFY_DRAFT_HELD',
        )
      }
      return w.transport(input, init)
    }
  const http = guarded(false)
  const write = guarded(true)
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
  if (!step || state.refused) {
    const places = await listLocations(shop, token, http)
    const place = payload.syncSettings
      ? places.find(
          (p) => p.isActive && p.id === payload.syncSettings!.locationId,
        )
      : chooseLocation(places)
    if (!place || (await findVariantBySku(shop, token, payload.sku, http)))
      return hold()
    state.refused = false
    try {
      state.ids = await setProduct(
        shop,
        token,
        payload,
        place.id,
        null,
        write,
        null,
        state.marker,
      )
    } catch (error) {
      if (error instanceof ShopifyDispatchRefused) throw error
      if (error instanceof ShopifyUserError && error.noProduct) {
        state.refused = true
        await save()
        return hold()
      }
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
    const slot = state.media.indexOf('')
    if (slot < 0) state.media.push(matches[0].id)
    else state.media[slot] = matches[0].id
    state.upload = null
    await save()
  }
  const checkMedia = (p: DraftProduct) => {
    const nodes = p.media.nodes
    const present = state.media.filter(Boolean)
    if (
      new Set(present).size !== present.length ||
      nodes.some((m) => !state.media.includes(m.id))
    )
      return hold()
    if (
      nodes.length !== present.length ||
      present.some((id) => !nodes.some((m) => m.id === id))
    )
      return pending()
  }
  if (!state.activating && !state.reorder) {
    const missing = state.media.filter(
      (id) => id && !listing.media.nodes.some((m) => m.id === id),
    )
    if (missing.length) {
      if (missing.some((id) => !state.failed.includes(id))) {
        const recovery = await client.rpc('shopify_draft_reconciled', {
          p_tenant: tenantId,
          p_export: exportId,
          p_step: step,
        })
        if (recovery.error || recovery.data !== true) return pending()
      }
      // A known failed copy has been removed or an operator has verified
      // the gap. Recheck the whole draft before releasing only those slots.
      listing = await read()
      if (
        listing.media.nodes.some(
          (m) => missing.includes(m.id) || !state.media.includes(m.id),
        )
      )
        return hold()
      state.media = state.media.map((id) => (missing.includes(id) ? '' : id))
      state.failed = []
      await save()
    }
  }
  checkMedia(listing)
  if (!state.activating) {
    for (const [slot, image] of approved.images.entries()) {
      if (state.media[slot]) continue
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
      try {
        const id = await createProductImage(
          shop,
          token,
          ids.productGid,
          url,
          marker,
          write,
        )
        state.media[slot] = id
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
    const failed = p.media.nodes
      .filter((m) => m.status === 'FAILED')
      .map((m) => m.id)
    if (failed.length) {
      if (!equal(failed, state.failed)) {
        state.failed = failed
        await save()
      }
      return hold()
    }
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
      state.reorder = await draftApi(shop, token, write).reorder(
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
    if (
      state.fingerprints &&
      !equal(
        state.fingerprints,
        snapshot(p.media.nodes).map((m) => m.hash),
      )
    )
      return hold()
    return p
  }
  listing = await waitFor(verified)
  if (listing.status === 'DRAFT') {
    if (state.activating && !state.fingerprints) return hold()
    state.fingerprints ??= snapshot(listing.media.nodes).map((m) => m.hash)
    state.activating = true
    await draftApi(shop, token, write).activate(ids.productGid)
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
  state.completed = true
  await save()
  return ids
}
