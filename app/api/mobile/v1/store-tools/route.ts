import { z } from 'zod'
import sharp from 'sharp'
import { readItemLabel } from '@/lib/engine/item-label'
import { mobileJson, MobileRequestError } from '@/lib/platform/mobile-seller'
import { mobileStoreAccess } from '@/lib/platform/mobile-store-access'
import { similarCommand, similarSearch } from '@/lib/assistance/similar-search'
import { clipConfig } from '@/lib/assistance/visual-search'
import { readSearchImage } from '@/lib/media/read-search-image'
import {
  indexImages,
  searchImage,
  readInsights,
} from '@/lib/engine/store-insights'
import { readItemPhotoBytes } from '@/lib/engine/item-photos'

export const maxDuration = 60
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('stores') }),
  z.strictObject({ action: z.literal('open'), tenantId: z.uuid() }),
  similarCommand.extend({ action: z.literal('search') }),
  z.strictObject({ action: z.literal('snapshot'), tenantId: z.uuid() }),
  z.strictObject({
    action: z.literal('index'),
    tenantId: z.uuid(),
    after: z.guid().nullable(),
  }),
])
function reply(value: object, status = 200) {
  return Response.json(value, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function POST(request: Request) {
  if (
    process.env.KOMISIO_MOBILE_API_ENABLED !== 'true' ||
    process.env.KOMISIO_INTAKE_ENABLED !== 'true'
  )
    return reply({}, 404)
  if (request.headers.has('origin')) return reply({}, 403)
  try {
    const { client, stores } = await mobileStoreAccess(request)
    const type = request.headers.get('content-type')?.split(';')[0].trim()
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(49000)])
    if (type === 'image/jpeg' || type === 'image/png') {
      const tenant = new URL(request.url).searchParams.get('tenant')
      if (!tenant || !stores.some((s) => s.id === tenant) || !clipConfig())
        return reply({}, 403)
      const bytes = await readSearchImage(request).catch(() => null)
      if (!bytes) return reply({}, 400)
      const found = await searchImage(client, tenant, bytes, signal)
      const matches = await Promise.all(
        found.matches.map(async ({ id, title, photo }) => {
          // Return small previews, never storage paths or public links.
          let preview: string | null = null
          try {
            const source = await readItemPhotoBytes(client, tenant, id, photo)
            if (source)
              preview = (
                await sharp(source.bytes, { limitInputPixels: 20000000 })
                  .rotate()
                  .resize(240, 240, { fit: 'inside', withoutEnlargement: true })
                  .jpeg({ quality: 72 })
                  .toBuffer()
              ).toString('base64')
          } catch {
            /* A missing preview must not hide an otherwise valid match. */
          }
          const label = await readItemLabel(client, tenant, id).catch(
            () => null,
          )
          const price =
            label?.id === id &&
            label.priceOre !== null &&
            Number.isSafeInteger(Number(label.priceOre))
              ? { ore: Number(label.priceOre), currency: label.currency }
              : null
          return { id, title, preview, price }
        }),
      )
      return reply({ matches })
    }
    const parsed = command.safeParse(await mobileJson(request))
    if (!parsed.success) return reply({}, 400)
    const c = parsed.data
    if (c.action === 'stores') return reply({ stores })
    const store = stores.find((s) => s.id === c.tenantId)
    if (!store) return reply({}, 403)
    if (c.action === 'open') {
      const enabled =
        clipConfig() &&
        (await client.rpc('can_find_item_image', { p_tenant: store.id }))
      return reply({
        ...store,
        images: !!enabled && !enabled.error && enabled.data === true,
      })
    }
    if (c.action === 'search')
      return reply(await similarSearch(client, c, signal))
    if (c.action === 'snapshot') {
      const snapshot = await readInsights(client, c.tenantId)
      if (!snapshot) return reply({}, 503)
      const { currency, from, through, categories, images } = snapshot
      return reply({
        currency,
        from,
        through,
        categories,
        images: images && !!clipConfig(),
      })
    }
    if (!clipConfig()) return reply({}, 403)
    return reply(await indexImages(client, c.tenantId, c.after, signal))
  } catch (e) {
    if (e instanceof MobileRequestError)
      return reply({ error: e.code }, e.status)
    return reply({ error: 'STORE_TOOLS_UNAVAILABLE' }, 503)
  }
}
