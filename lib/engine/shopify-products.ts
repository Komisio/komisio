import { readSyncPreferences } from './sync-preferences'
import { publishProduct } from '../../extensions/shopify/publications'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  chooseLocation,
  createProductImage,
  findVariantBySku,
  listLocations,
  productPayload,
  setProduct,
  ShopifyUserError,
  stageImageUpload,
} from '../../extensions/shopify/products'
import { photoLimit } from '../media/reception-photo'
import { receptionDerivative } from '../media/reception-image'
import { publishReviewedDraft, verifiedDraftProof } from './shopify-draft'
import { shopifyAccessToken } from './shopify-connection'

// Products out (step 2): prepare records the payload, the request is made
// once, the outcome is recorded. A lost answer is recorded as unknown and
// the next run reconciles by sku before creating anything, so a product is
// never created twice for one item. Owner or admin, one item per call.
const ore = z.union([z.number().int(), z.string()]).transform(Number)
export const shopifyCandidates = z
  .array(
    z.object({
      itemId: z.guid(),
      reference: z.string(),
      title: z.string().nullable(),
      priceOre: ore,
      exportedBefore: z.boolean(),
    }),
  )
  .max(20)
export const shopifyProductStatus = z
  .array(
    z.object({
      itemId: z.guid(),
      reference: z.string(),
      title: z.string(),
      price: z.string(),
      exportId: z.uuid(),
      createdAt: z.string(),
      status: z.enum(['pending', 'synced', 'failed', 'unknown']),
      errorCode: z.string().nullable(),
      productGid: z.string().nullable(),
      decidedAt: z.string().nullable(),
      imageStatus: z
        .enum(['synced', 'pending', 'failed'])
        .nullable()
        .optional(),
    }),
  )
  .max(50)

export async function readShopifyCandidates(
  client: SupabaseClient,
  tenantId: string,
) {
  const r = await client.rpc('shopify_product_candidates', {
    p_tenant: z.uuid().parse(tenantId),
  })
  if (r.error?.code === 'PGRST202') return null
  if (r.error) throw new Error('FORBIDDEN')
  return shopifyCandidates.parse(r.data)
}

export async function readShopifyProductStatus(
  client: SupabaseClient,
  tenantId: string,
) {
  const r = await client.rpc('shopify_product_status', {
    p_tenant: z.uuid().parse(tenantId),
  })
  if (r.error?.code === 'PGRST202') return null
  if (r.error) throw new Error('FORBIDDEN')
  return shopifyProductStatus.parse(r.data).map((product, index) => {
    const proof = r.data[index]?.proof
    if (
      !proof ||
      verifiedDraftProof(
        tenantId,
        product.itemId,
        product.exportId,
        product.productGid,
        proof,
        process.env,
      )
    )
      return product
    return {
      ...product,
      status: 'unknown' as const,
      errorCode: 'SHOPIFY_DRAFT_HELD',
      imageStatus: 'pending' as const,
      productGid: null,
    }
  })
}

export const exportShopifyItemInput = z.strictObject({
  tenantId: z.uuid(),
  requestId: z.uuid(),
  itemId: z.guid(),
})

export async function exportShopifyItem(
  client: SupabaseClient,
  input: unknown,
  source: Record<string, string | undefined>,
  http?: typeof fetch,
) {
  const c = exportShopifyItemInput.parse(input)
  const preferences = await readSyncPreferences(client, c.tenantId)
  const includeImage =
    preferences?.find((p) => p.provider === 'shopify')?.images ?? false
  let sent = false
  const { accessToken, row, dispatch } = await shopifyAccessToken(
    client,
    c.tenantId,
    source,
    async (input, init) => {
      sent = true
      return (http ?? fetch)(input, init)
    },
  )
  if (row.reviewed && !includeImage) throw new Error('SHOPIFY_DRAFT_HELD')
  const prepared = await client.rpc('prepare_shopify_product', {
    p_tenant: c.tenantId,
    p_item: c.itemId,
  })
  if (prepared.error) throw new Error(prepared.error.message)
  const exportId = z.uuid().parse(prepared.data)
  const stored = await client
    .from('shopify_product_exports')
    .select('payload,product_gid')
    .eq('tenant_id', c.tenantId)
    .eq('id', exportId)
    .single()
  if (stored.error) throw new Error('SHOPIFY_READ_FAILED')
  const payload = productPayload.parse(stored.data.payload)
  const finish = async (
    status: 'synced' | 'failed' | 'unknown',
    error: string | null,
    ids?: {
      productGid: string
      variantGid: string
      inventoryItemGid: string | null
    },
  ) => {
    const r = await client.rpc('finish_shopify_product', {
      p_tenant: c.tenantId,
      p_export: exportId,
      p_status: status,
      p_error: error,
      p_product_gid: ids?.productGid ?? null,
      p_variant_gid: ids?.variantGid ?? null,
      p_inventory_item_gid: ids?.inventoryItemGid ?? null,
    })
    if (r.error) throw new Error('SHOPIFY_OUTCOME_FAILED')
  }
  if (row.reviewed) {
    async function completion(error: string | null) {
      const r = await client.rpc('shopify_draft_result', {
        p_tenant: c.tenantId,
        p_export: exportId,
        p_error: error,
      })
      if (r.error) throw new Error('SHOPIFY_DRAFT_HELD')
      const gid = z.string().nullable().parse(r.data)
      if (gid) {
        const proof = await client.rpc('shopify_draft_proof', {
          p_tenant: c.tenantId,
          p_export: exportId,
        })
        if (
          proof.error ||
          !verifiedDraftProof(
            c.tenantId,
            c.itemId,
            exportId,
            gid,
            proof.data,
            source,
          )
        )
          throw new Error('SHOPIFY_DRAFT_HELD')
      }
      return gid
    }
    const synced = (productGid: string) => ({
      exportId,
      productGid,
      status: 'synced' as const,
      updated: false,
      image: 'synced' as const,
    })
    const done = await completion(null)
    if (done) return synced(done)
    try {
      const ids = await publishReviewedDraft({
        client,
        source,
        tenantId: c.tenantId.toLowerCase(),
        itemId: c.itemId.toLowerCase(),
        exportId,
        payload,
        row,
        accessToken,
        transport: http ?? fetch,
      })
      await finish('synced', null, ids)
      return synced(ids.productGid)
    } catch (e) {
      const code = safeCode(e)
      if (code === 'SHOPIFY_DRAFT_BUSY' || code === 'SHOPIFY_PAUSED')
        throw new Error(code)
      const error = ['SHOPIFY_DRAFT_HELD', 'SHOPIFY_MEDIA_CHANGED'].includes(
        code,
      )
        ? code
        : 'SHOPIFY_DRAFT_PENDING'
      const complete = await completion(error)
      if (complete) return synced(complete)
      throw new Error(error)
    }
  }
  // Preflight: a location to hold the unit, and whether the sku already exists
  // (an earlier unknown outcome, or a product created by hand in the shop).
  let existing: string | null = stored.data.product_gid ?? null
  let variantId: string | null = null
  let locationId: string
  try {
    const places = await listLocations(row.shopDomain, accessToken, dispatch)
    const place = payload.syncSettings
      ? places.find(
          (l) => l.id === payload.syncSettings!.locationId && l.isActive,
        )
      : chooseLocation(places)
    if (!place) throw new Error('SHOPIFY_NO_LOCATION')
    locationId = place.id
    const found = await findVariantBySku(
      row.shopDomain,
      accessToken,
      payload.sku,
      dispatch,
    )
    if (existing && (!found || found.productGid !== existing))
      throw new Error('SHOPIFY_SKU_AMBIGUOUS')
    if (found) {
      existing = found.productGid
      variantId = found.variantGid
    }
  } catch (e) {
    const code = safeCode(e)
    await finish('failed', code)
    throw new Error(code)
  }
  // The token guard runs before the transport. A refusal here cannot
  // have created a remote product.
  sent = false
  try {
    const result = await setProduct(
      row.shopDomain,
      accessToken,
      payload,
      locationId,
      existing,
      dispatch,
      variantId,
    )
    if (payload.syncSettings) {
      const publications = [
        payload.syncSettings.webPublicationId,
        payload.syncSettings.posPublicationId,
      ].filter((id): id is string => id !== null)
      await publishProduct(
        row.shopDomain,
        accessToken,
        result.productGid,
        publications,
        dispatch,
      )
    }
    await finish('synced', null, result)
    const image = includeImage
      ? await attachImage(
          client,
          c.tenantId,
          c.itemId,
          row.shopDomain,
          accessToken,
          payload.title,
          row,
          dispatch,
        )
      : ('none' as const)
    return {
      exportId,
      status: 'synced' as const,
      productGid: result.productGid,
      updated: existing !== null,
      image,
    }
  } catch (e) {
    if (!sent) {
      await finish('failed', 'SHOPIFY_CONNECTION_CHANGED')
      throw new Error('SHOPIFY_CONNECTION_CHANGED')
    }
    if (e instanceof ShopifyUserError) {
      // Shopify answered and refused: nothing was created.
      await finish('failed', 'SHOPIFY_PRODUCT_REJECTED')
      throw e
    }
    const code = safeCode(e)
    // Anything else after the request left: the answer is unknown, so the
    // next run looks the sku up before it creates.
    await finish(
      'unknown',
      code === 'SHOPIFY_READ_FAILED' ? 'SHOPIFY_OUTCOME_UNKNOWN' : code,
    )
    throw new Error(
      code === 'SHOPIFY_READ_FAILED' ? 'SHOPIFY_OUTCOME_UNKNOWN' : code,
    )
  }
}

const imageClaim = z.object({
  id: z.uuid(),
  fresh: z.boolean(),
  bucket: z
    .enum(['reception-photos', 'item-photos'])
    .default('reception-photos'),
  reference: z
    .string()
    .regex(/^[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.(jpg|png)$/),
  productGid: z.string(),
  mediaGid: z.string().nullable(),
})

/**
 * Send the current default photo once when enabled for this account.
 * Uncertain media creation is held rather than creating duplicate images.
 */
async function attachImage(
  client: SupabaseClient,
  tenantId: string,
  itemId: string,
  shop: string,
  accessToken: string,
  title: string,
  fence: { control: string; revision: string },
  http?: typeof fetch,
): Promise<'synced' | 'none' | 'failed'> {
  const parameters = {
    p_tenant: tenantId,
    p_id: randomUUID(),
    p_item: itemId,
    p_control: fence.control,
    p_revision: fence.revision,
  }
  const prepared = await client.rpc('prepare_shopify_sync_image', parameters)
  if (prepared.error) return 'failed'
  if (prepared.data === null) return 'none'
  const claim = imageClaim.safeParse(prepared.data)
  if (!claim.success) return 'failed'
  if (claim.data.mediaGid) return 'synced'
  if (!claim.data.fresh) return 'failed'
  const requireCurrent = async () => {
    const current = await client.rpc('prepare_shopify_sync_image', parameters)
    if (
      current.error ||
      current.data?.id !== claim.data.id ||
      current.data?.reference !== claim.data.reference ||
      (current.data?.bucket ?? 'reception-photos') !== claim.data.bucket
    )
      throw new Error('SHOPIFY_IMAGE_SOURCE_CHANGED')
  }
  if (!claim.data.reference.startsWith(`${tenantId}/`)) return 'failed'
  const record = async (mediaGid: string | null, error: string | null) => {
    await client.rpc('record_shopify_image_result', {
      p_tenant: tenantId,
      p_intent: claim.data.id,
      p_media_gid: mediaGid,
      p_error: error,
    })
  }
  try {
    const downloaded = await client.storage
      .from(claim.data.bucket)
      .download(claim.data.reference)
    if (
      downloaded.error ||
      !downloaded.data ||
      downloaded.data.size > photoLimit
    )
      throw new Error('SHOPIFY_IMAGE_INVALID')
    let bytes: Buffer
    try {
      bytes = await receptionDerivative(
        new Uint8Array(await downloaded.data.arrayBuffer()),
      )
    } catch {
      throw new Error('SHOPIFY_IMAGE_INVALID')
    }
    await requireCurrent()
    const resourceUrl = await stageImageUpload(
      shop,
      accessToken,
      `${itemId}.jpg`,
      bytes,
      http,
    )
    await requireCurrent()
    const mediaGid = await createProductImage(
      shop,
      accessToken,
      claim.data.productGid,
      resourceUrl,
      title,
      http,
    )
    await record(mediaGid, null)
    return 'synced'
  } catch (e) {
    await record(null, safeCode(e))
    return 'failed'
  }
}

function safeCode(e: unknown) {
  const message = e instanceof Error ? e.message : ''
  return /^SHOPIFY_[A-Z_]{1,80}$/.test(message)
    ? message
    : 'SHOPIFY_EXPORT_FAILED'
}
