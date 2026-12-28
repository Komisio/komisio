import sharp from 'sharp'
import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import type { scanWithOpenAI } from './scan-pilot'

export const lookup = z.strictObject({
  action: z.literal('finds'),
  storeId: z.uuid(),
  q: z.string().trim().max(80).default(''),
  id: z.uuid().optional(),
})
const visitRadiusMeters = 1000
const maxUncertaintyMeters = 1000
const fix = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().positive().max(maxUncertaintyMeters),
  timestamp: z.number().positive(),
  mocked: z.literal(false),
})
function checkVisit(
  location: z.infer<typeof fix>,
  store: { latitude: number; longitude: number },
  observedAt: string,
  now = Date.now(),
) {
  if (
    !fix.safeParse(location).success ||
    !Number.isFinite(Date.parse(observedAt)) ||
    Math.abs(location.timestamp - now) > 60000 ||
    location.timestamp > now + 10000 ||
    Math.abs(Date.parse(observedAt) - location.timestamp) > 90000
  )
    return 'VISIT_REQUIRED' as const
  const rad = Math.PI / 180
  const h =
    Math.sin(((location.latitude - store.latitude) * rad) / 2) ** 2 +
    Math.cos(location.latitude * rad) *
      Math.cos(store.latitude * rad) *
      Math.sin(((location.longitude - store.longitude) * rad) / 2) ** 2
  const meters = 12742000 * Math.asin(Math.sqrt(Math.min(1, h)))
  // Evaluate the reported point, without shrinking the radius by its uncertainty.
  return meters <= visitRadiusMeters ? null : ('OUTSIDE_STORE_RADIUS' as const)
}

export function nearStore(...args: Parameters<typeof checkVisit>) {
  return checkVisit(...args) === null
}

export class VisitError extends Error {
  constructor(
    readonly code:
      'OUTSIDE_STORE_RADIUS' | 'VISIT_REQUIRED' | 'STORE_UNAVAILABLE',
  ) {
    super(code)
  }
}
const base = z.strictObject({
  storeId: z.uuid(),
  observedAt: z.iso.datetime(),
})
export const destination = z.discriminatedUnion('consent', [
  base.extend({ consent: z.literal('private-preview-v1') }),
  base.extend({ consent: z.literal('public-preview-v1'), location: fix }),
])
type Destination = z.infer<typeof destination>
type Item = Awaited<ReturnType<typeof scanWithOpenAI>>['item']

export async function preview(image: string) {
  const buf = Buffer.from(image.slice(image.indexOf(',') + 1), 'base64')
  for (const size of [640, 384, 256]) {
    const output = await sharp(buf, { limitInputPixels: 20000000 })
      .resize({
        width: size,
        height: size,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 76 })
      .toBuffer()
    if (output.length <= 98304) return output.toString('base64')
  }
  throw Error('INVALID_PREVIEW')
}
export async function prepareFind(client: SupabaseClient, find: Destination) {
  const age = Date.now() - Date.parse(find.observedAt)
  if (age > 86400000 || age < -120000) return null
  const publish = find.consent === 'public-preview-v1'
  if (publish && (age > 120000 || age < -10000)) return null
  const { data, error } = await client
    .rpc(publish ? 'finds_public_store' : 'finds_store', {
      p_store: find.storeId,
    })
    .maybeSingle()
  if (error) throw Error('DIRECTORY_UNAVAILABLE')
  const market = z
    .object({
      currency: z.string(),
      content_language: z.string(),
      latitude: z.number().optional(),
      longitude: z.number().optional(),
    })
    .nullable()
    .parse(data)
  // Recognition of label prices is currently calibrated for Swedish shops only.
  if (market?.currency !== 'SEK' || market.content_language !== 'sv-SE') {
    if (publish) throw new VisitError('STORE_UNAVAILABLE')
    return null
  }
  const shop =
    market.latitude !== undefined && market.longitude !== undefined
      ? { latitude: market.latitude, longitude: market.longitude }
      : null
  if (publish) {
    if (!shop) throw new VisitError('STORE_UNAVAILABLE')
    const issue = checkVisit(find.location, shop, find.observedAt)
    if (issue) throw new VisitError(issue)
  }
  return async (id: string, item: Item, image: string) => {
    const saved = await client.rpc(
      publish ? 'publish_new_find' : 'record_find',
      {
        ...(publish && shop
          ? { p_shop_lat: shop.latitude, p_shop_lon: shop.longitude }
          : {}),
        p_store: find.storeId,
        p_id: id,
        p_at: find.observedAt,
        p_currency: market.currency,
        p_language: market.content_language,
        p_item: item,
        p_preview: await preview(image),
      },
    )
    if (
      saved.error ||
      (publish ? !z.uuid().safeParse(saved.data).success : saved.data !== id)
    )
      throw Error('FIND_NOT_SAVED')
    return publish ? (saved.data as string) : null
  }
}
