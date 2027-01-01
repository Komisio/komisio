import { platformContext } from '@/lib/platform/context'
import { boundedJson } from '@/lib/http/bounded-json'
import { shopifyQueue, StaleQueueClaim } from '@/lib/engine/shopify-queue'
import { queueCommand } from '@/lib/engine/shopify-queue-types'

export async function POST(request: Request) {
  const reply = (body: object, status = 200) =>
    Response.json(body, {
      status,
      headers: { 'Cache-Control': 'private, no-store' },
    })
  if (process.env.KOMISIO_INTAKE_ENABLED !== 'true')
    return reply({ error: 'NOT_FOUND' }, 404)
  const url = process.env.NEXT_PUBLIC_APP_URL
  if (!url || request.headers.get('origin') !== new URL(url).origin)
    return reply({ error: 'FORBIDDEN' }, 403)
  try {
    const ctx = await platformContext()
    if (
      !ctx ||
      ctx.mfaRequired ||
      !ctx.user.email_confirmed_at ||
      ctx.user.app_metadata.komisio_password_recovery_pending === true
    )
      return reply({ error: 'AUTH_REQUIRED' }, 401)
    if (
      ctx.support ||
      !ctx.active ||
      !['owner', 'admin'].includes(ctx.active.role)
    )
      return reply({ error: 'FORBIDDEN' }, 403)
    const result = queueCommand.safeParse(
      await boundedJson(request, 4096).catch(() => null),
    )
    if (!result.success) return reply({ error: 'INVALID_INPUT' }, 400)
    if (result.data.tenantId !== ctx.active.id)
      return reply({ error: 'TENANT_CHANGED' }, 409)
    return reply(await shopifyQueue(ctx.client, result.data, process.env))
  } catch (e) {
    if (e instanceof StaleQueueClaim)
      return reply({ state: 'held', reason: 'changed' })
    return reply({ error: 'changed' }, 409)
  }
}
