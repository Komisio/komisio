import { z } from 'zod'
import { platformContext } from '@/lib/platform/context'
import { similarEnabled } from '@/lib/engine/similar-items'
import {
  indexImages,
  searchImage,
  setSharing,
} from '@/lib/engine/store-insights'
import { clipConfig } from '@/lib/assistance/visual-search'
import { boundedJson } from '@/lib/http/bounded-json'
import { readSearchImage as image } from '@/lib/media/read-search-image'

export const maxDuration = 60
const command = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('share'),
    share: z.boolean(),
    month: z.iso.date(),
  }),
  z.strictObject({ action: z.literal('index'), after: z.guid().nullable() }),
])
function reply(value: object, status = 200) {
  return Response.json(value, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
export async function POST(request: Request) {
  if (process.env.KOMISIO_INTAKE_ENABLED !== 'true') return reply({}, 404)
  try {
    const origin = process.env.NEXT_PUBLIC_APP_URL
    if (!origin || request.headers.get('origin') !== new URL(origin).origin)
      return reply({}, 403)
    const ctx = await platformContext()
    if (!ctx || ctx.mfaRequired) return reply({}, 401)
    const tenant = new URL(request.url).searchParams.get('tenant')
    if (
      !tenant ||
      ctx.support ||
      ctx.active?.id !== tenant ||
      !['owner', 'admin', 'staff'].includes(ctx.active.role)
    )
      return reply({}, 403)
    const type = request.headers.get('content-type')?.split(';')[0]
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(49000)])
    if (type === 'application/json') {
      const parsed = command.safeParse(
        await boundedJson(request).catch(() => null),
      )
      if (!parsed.success) return reply({}, 400)
      const c = parsed.data
      if (c.action === 'share') {
        if (ctx.active.role !== 'owner' || (c.share && !similarEnabled(tenant)))
          return reply({}, 403)
        return reply(await setSharing(ctx.client, tenant, c.share, c.month))
      }
      if (
        ctx.active.role === 'staff' ||
        !similarEnabled(tenant) ||
        !clipConfig()
      )
        return reply({}, 403)
      return reply(await indexImages(ctx.client, tenant, c.after, signal))
    }
    if (type !== 'image/jpeg' && type !== 'image/png') return reply({}, 415)
    if (!similarEnabled(tenant) || !clipConfig()) return reply({}, 403)
    const raw = await image(request).catch(() => null)
    if (!raw) return reply({}, 400)
    return reply(await searchImage(ctx.client, tenant, raw, signal))
  } catch {
    return reply({ error: 'INSIGHTS_UNAVAILABLE' }, 503)
  }
}
