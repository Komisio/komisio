import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { currencyCode } from './money'
import { readItemPhotoBytes } from './item-photos'
import { imageVector } from '../assistance/visual-search'

const n = z.number().int().nonnegative()
const metric = z.object({ rate: n.max(100), medianOre: n })
const snapshot = z.object({
  currency: currencyCode,
  month: z.iso.date(),
  from: z.iso.date(),
  through: z.iso.date(),
  country: z.string().nullable(),
  images: z.boolean(),
  shared: z.boolean(),
  sample: metric.nullable(),
  peers: metric.nullable(),
  categories: z.array(
    z.object({
      category: z.string(),
      stock: n,
      sales: n,
      observed: n,
      fast: n,
      forecast: n.nullable(),
    }),
  ),
})
export type StoreInsights = z.infer<typeof snapshot>
export async function readInsights(client: SupabaseClient, tenant: string) {
  const { data, error } = await client.rpc('store_insights', {
    p_tenant: tenant,
  })
  if (error || !data) return null
  return snapshot.parse(data)
}
export async function setSharing(
  client: SupabaseClient,
  tenant: string,
  share: boolean,
  month: string,
) {
  const { data, error } = await client.rpc('share_store_market', {
    p_tenant: tenant,
    p_share: share,
    p_month: month,
  })
  if (error || data !== share) throw Error('SHARING_FAILED')
  return { shared: data }
}
const photo = z.object({ id: z.guid(), photo: z.guid() })
const matches = z.array(photo.extend({ title: z.string().max(512) })).max(5)
export type ImageMatch = z.infer<typeof matches>[number]
export async function searchImage(
  client: SupabaseClient,
  tenant: string,
  bytes: Uint8Array,
  signal: AbortSignal,
) {
  const allowed = await client.rpc('can_find_item_image', { p_tenant: tenant })
  if (allowed.error || allowed.data !== true) throw Error('FORBIDDEN')
  const vec = await imageVector(bytes, signal)
  const { data, error } = await client.rpc('find_item_image', {
    p_tenant: tenant,
    p_vector: vec,
  })
  if (error) throw Error('SEARCH_FAILED')
  return { matches: matches.parse(data) }
}
export async function indexImages(
  client: SupabaseClient,
  tenant: string,
  after: string | null,
  signal: AbortSignal,
) {
  const { data, error } = await client.rpc('pending_item_images', {
    p_tenant: tenant,
    p_after: after,
  })
  if (error) throw Error('INDEX_FAILED')
  const { jobs, cursor } = z
    .object({ jobs: z.array(photo).max(6), cursor: z.guid().nullable() })
    .parse(data)
  let indexed = 0
  for (const job of jobs) {
    signal.throwIfAborted()
    try {
      const img = await readItemPhotoBytes(client, tenant, job.id, job.photo)
      if (!img) continue
      const vec = await imageVector(img.bytes, signal)
      const saved = await client.rpc('save_item_image_vector', {
        p_tenant: tenant,
        p_item: job.id,
        p_photo: job.photo,
        p_vector: vec,
      })
      if (!saved.error && saved.data === true) indexed++
    } catch {
      signal.throwIfAborted()
    }
  }
  return { cursor, indexed, skipped: jobs.length - indexed }
}
