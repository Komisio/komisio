import type { SupabaseClient } from '@supabase/supabase-js'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { readItemPhotos, type ItemPhotoState } from './item-photos'
import { photoLimit, photoType } from '../media/reception-photo'
import { receptionDerivative } from '../media/reception-image'

const mediaGid = z
  .string()
  .regex(/^gid:\/\/shopify\/MediaImage\/[1-9]\d*$/)
  .max(200)
const derivative = z.strictObject({
  format: z.literal('jpeg-v1'),
  bytes: z.number().int().min(12).max(1048576),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})
const binding = z.strictObject({
  tenantId: z.uuid().toLowerCase(),
  itemId: z.guid().toLowerCase(),
  connectionRevision: z.string().regex(/^[1-9]\d*$/),
  galleryRevision: z.number().int().nonnegative(),
  productGid: z
    .string()
    .regex(/^gid:\/\/shopify\/Product\/[1-9]\d*$/)
    .max(200)
    .nullable(),
  version: z.number().int().nonnegative(),
  legacy: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('none') }),
    z.strictObject({ status: z.literal('review') }),
    z.strictObject({
      status: z.literal('managed'),
      photoId: z.guid().toLowerCase(),
      mediaGid,
    }),
  ]),
})
const stateSchema = z.strictObject({
  context: binding,
  approved: z
    .strictObject({
      version: z.number().int().positive(),
      requestId: z.guid().toLowerCase(),
      images: z
        .array(
          z.strictObject({
            photoId: z.guid().toLowerCase(),
            derivative,
            mediaGid: mediaGid.nullable(),
          }),
        )
        .min(1)
        .max(20),
    })
    .nullable(),
})
type Binding = z.infer<typeof binding>
const target = z.strictObject({
  tenantId: z.uuid().toLowerCase(),
  itemId: z.guid().toLowerCase(),
})
const command = target.extend({
  requestId: z.guid().toLowerCase(),
  expected: binding,
  photoIds: z
    .array(z.guid().toLowerCase())
    .min(1)
    .max(20)
    .refine((ids) => new Set(ids).size === ids.length),
})

function checkedState(data: unknown, tenantId: string, itemId: string) {
  const result = stateSchema.safeParse(data)
  if (
    !result.success ||
    result.data.context.tenantId !== tenantId ||
    result.data.context.itemId !== itemId ||
    (result.data.approved &&
      result.data.context.version !== result.data.approved.version)
  )
    throw new Error('SHOPIFY_MEDIA_CHANGED')
  const {
    approved,
    context: { legacy },
  } = result.data
  if (approved) {
    const ids = new Set(approved.images.map((image) => image.photoId))
    if (
      ids.size !== approved.images.length ||
      legacy.status === 'review' ||
      approved.images.some(
        (image) =>
          image.mediaGid !==
          (legacy.status === 'managed' && legacy.photoId === image.photoId
            ? legacy.mediaGid
            : null),
      )
    )
      throw new Error('SHOPIFY_MEDIA_REVIEW')
  }
  return result.data
}

function reject(message: string): never {
  if (
    [
      'SHOPIFY_NOT_CONNECTED',
      'POS_SOURCE_MANAGED',
      'FORBIDDEN',
      'SHOPIFY_MEDIA_CHANGED',
      'SHOPIFY_MEDIA_REVIEW',
      'REQUEST_CONFLICT',
      'PHOTO_NOT_FOUND',
      'ITEM_NOT_FOUND',
    ].includes(message)
  )
    throw new Error(message)
  throw new Error('SHOPIFY_MEDIA_UNCONFIRMED')
}

export async function readShopifyMedia(
  client: SupabaseClient,
  tenant: string,
  item: string,
) {
  const { tenantId, itemId } = target.parse({ tenantId: tenant, itemId: item })
  const response = await client.rpc('shopify_media_state', {
    p_tenant: tenantId,
    p_item: itemId,
  })
  if (response.error) reject(response.error.message)
  return checkedState(response.data, tenantId, itemId)
}

function matches(a: Binding, b: Binding, version = b.version) {
  return (
    a.tenantId === b.tenantId &&
    a.itemId === b.itemId &&
    a.version === version &&
    a.connectionRevision === b.connectionRevision &&
    a.galleryRevision === b.galleryRevision &&
    a.productGid === b.productGid &&
    JSON.stringify(a.legacy) === JSON.stringify(b.legacy)
  )
}

async function gallery(client: SupabaseClient, ctx: Binding) {
  const [state] = await readItemPhotos(client, ctx.tenantId, [ctx.itemId])
  if (state?.itemId !== ctx.itemId || state.revision !== ctx.galleryRevision)
    throw new Error('SHOPIFY_MEDIA_CHANGED')
  return state
}

// A content address plus the recipe identifies the exact web copy. Only a
// regenerated, matching JPEG may leave the engine. Raw paths stay internal.
async function webCopy(
  client: SupabaseClient,
  tenantId: string,
  state: ItemPhotoState,
  photoId: string,
) {
  const sources = state.photos.filter((p) => p.id === photoId)
  const photo = sources[0]
  if (
    sources.length !== 1 ||
    !photo.path.startsWith(tenantId + '/') ||
    (photo.bucket === 'item-photos' &&
      photo.path !== [tenantId, state.itemId, photoId + '.jpg'].join('/'))
  )
    throw new Error('PHOTO_NOT_FOUND')
  try {
    const { data, error } = await client.storage
      .from(photo.bucket)
      .download(photo.path)
    if (error || !data || data.size > photoLimit) throw new Error()
    const bytes = new Uint8Array(await data.arrayBuffer())
    if (data.type !== photoType(bytes).mime) throw new Error()
    const jpeg = await receptionDerivative(bytes)
    return {
      jpeg,
      link: {
        photoId,
        derivative: {
          format: 'jpeg-v1',
          bytes: jpeg.byteLength,
          sha256: createHash('sha256').update(jpeg).digest('hex'),
        },
      },
    }
  } catch {
    throw new Error('SHOPIFY_IMAGE_INVALID')
  }
}

// Explicit approval only. Do not call from preview, background sync or intake.
export async function approveShopifyMedia(
  client: SupabaseClient,
  input: unknown,
) {
  const parsed = command.safeParse(input)
  if (!parsed.success) throw new Error('INVALID_INPUT')
  const { tenantId, itemId, requestId, photoIds, expected } = parsed.data
  if (expected.tenantId !== tenantId || expected.itemId !== itemId)
    throw new Error('SHOPIFY_MEDIA_CHANGED')
  const current = await readShopifyMedia(client, tenantId, itemId)
  if (current.context.legacy.status === 'review')
    throw new Error('SHOPIFY_MEDIA_REVIEW')
  const retry = current.approved?.requestId === requestId
  if (!matches(current.context, expected, expected.version + (retry ? 1 : 0)))
    throw new Error('SHOPIFY_MEDIA_CHANGED')
  const state = await gallery(client, current.context)
  const links: Array<Awaited<ReturnType<typeof webCopy>>['link']> = []
  // Bound memory even for a gallery of twenty large originals.
  for (const id of photoIds)
    links.push((await webCopy(client, tenantId, state, id)).link)
  const saved = await client.rpc('approve_shopify_media', {
    p_tenant: tenantId,
    p_item: itemId,
    p_request: requestId,
    p_expected: expected,
    p_images: links,
  })
  if (saved.error) reject(saved.error.message)
  const result = checkedState(saved.data, tenantId, itemId)
  if (
    !matches(result.context, expected, expected.version + 1) ||
    result.approved?.requestId !== requestId ||
    result.approved.images.length !== links.length ||
    result.approved.images.some(
      ({ photoId, derivative }, i) =>
        photoId !== links[i].photoId ||
        derivative.sha256 !== links[i].derivative.sha256 ||
        derivative.bytes !== links[i].derivative.bytes,
    )
  )
    throw new Error('SHOPIFY_MEDIA_UNCONFIRMED')
  return result
}

export async function readApprovedShopifyWebCopy(
  client: SupabaseClient,
  input: unknown,
) {
  const { tenantId, itemId, version, photoId, requestId } = target
    .extend({
      version: z.number().int().positive(),
      photoId: z.guid().toLowerCase(),
      requestId: z.guid().toLowerCase(),
    })
    .parse(input)
  const { approved, context } = await readShopifyMedia(client, tenantId, itemId)
  const image = approved?.images.find((i) => i.photoId === photoId)
  if (
    !image ||
    approved?.version !== version ||
    approved.requestId !== requestId
  )
    throw new Error('SHOPIFY_MEDIA_CHANGED')
  const { jpeg, link } = await webCopy(
    client,
    tenantId,
    await gallery(client, context),
    photoId,
  )
  if (
    image.derivative.sha256 !== link.derivative.sha256 ||
    image.derivative.bytes !== jpeg.byteLength
  )
    throw new Error('SHOPIFY_MEDIA_CHANGED')
  const now = await readShopifyMedia(client, tenantId, itemId)
  if (
    !matches(now.context, context) ||
    now.approved?.requestId !== approved.requestId
  )
    throw new Error('SHOPIFY_MEDIA_CHANGED')
  return jpeg
}
