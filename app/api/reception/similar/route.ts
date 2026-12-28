import {
  similarCommand as command,
  similarSearch,
} from '@/lib/assistance/similar-search'
import { platformContext } from '@/lib/platform/context'
import { boundedJson } from '@/lib/http/bounded-json'
import { similarEnabled } from '@/lib/engine/similar-items'
function reply(value: object, status = 200) {
  return Response.json(value, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
export async function POST(request: Request) {
  const env = process.env
  if (env.KOMISIO_INTAKE_ENABLED !== 'true')
    return reply({ error: 'NOT_FOUND' }, 404)
  try {
    if (
      !env.NEXT_PUBLIC_APP_URL ||
      request.headers.get('origin') !== new URL(env.NEXT_PUBLIC_APP_URL).origin
    )
      return reply({ error: 'FORBIDDEN' }, 403)
    const ctx = await platformContext()
    if (!ctx || ctx.mfaRequired) return reply({ error: 'AUTH_REQUIRED' }, 401)
    const c = command.safeParse(await boundedJson(request).catch(() => null))
    if (!c.success) return reply({ error: 'INVALID_INPUT' }, 400)
    const { tenantId } = c.data
    if (
      ctx.support ||
      ctx.active?.id !== tenantId ||
      !['owner', 'admin', 'staff'].includes(ctx.active.role)
    )
      return reply({ error: 'FORBIDDEN' }, 403)
    if (!similarEnabled(tenantId)) return reply({ error: 'NOT_FOUND' }, 404)
    return reply(await similarSearch(ctx.client, c.data, request.signal))
  } catch {
    return reply({ error: 'SIMILAR_UNAVAILABLE' }, 503)
  }
}
