import { platformContext } from '@/lib/platform/context'
import { boundedJson } from '@/lib/http/bounded-json'
import {
  publishedCommand,
  publishedErrors,
  publishedShopifyMedia,
} from '@/lib/engine/shopify-published'

export async function POST(request: Request) {
  const reply = (body: object, status = 200) =>
    Response.json(body, {
      status,
      headers: { 'Cache-Control': 'private, no-store' },
    })
  if (process.env.KOMISIO_INTAKE_ENABLED !== 'true')
    return reply({ error: 'NOT_FOUND' }, 404)
  const origin = process.env.NEXT_PUBLIC_APP_URL
  if (!origin || request.headers.get('origin') !== new URL(origin).origin)
    return reply({ error: 'FORBIDDEN' }, 403)
  try {
    const ctx = await platformContext()
    if (!ctx || ctx.mfaRequired) return reply({ error: 'AUTH_REQUIRED' }, 401)
    if (!ctx.active || !['owner', 'admin'].includes(ctx.active.role))
      return reply({ error: 'FORBIDDEN' }, 403)
    const cmd = publishedCommand.safeParse(
      await boundedJson(request, 4096).catch(() => null),
    )
    if (!cmd.success) return reply({ error: 'INVALID_INPUT' }, 400)
    if (cmd.data.tenantId !== ctx.active.id)
      return reply({ error: 'TENANT_CHANGED' }, 409)
    return reply(await publishedShopifyMedia(ctx.client, cmd.data, process.env))
  } catch (err) {
    const code =
      err instanceof Error && publishedErrors.includes(err.message)
        ? err.message
        : 'SHOPIFY_MEDIA_UNCONFIRMED'
    return reply({ error: code }, code === 'FORBIDDEN' ? 403 : 409)
  }
}
