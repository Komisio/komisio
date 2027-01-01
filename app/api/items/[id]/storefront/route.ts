import { suggestStorefront } from '@/lib/assistance/storefront-suggestions'
import { suggestionCommand } from '@/lib/engine/storefront-suggestion-types'
import { platformContext } from '@/lib/platform/context'
import { boundedJson } from '@/lib/http/bounded-json'
import { saveStorefront } from '@/lib/engine/storefront'
import { storefrontCommand } from '@/lib/engine/storefront-types'

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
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
    const { id } = await params
    const cmd = storefrontCommand
      .or(suggestionCommand)
      .safeParse(await boundedJson(request, 524288).catch(() => null))
    if (!cmd.success || cmd.data.itemId !== id)
      return reply({ error: 'INVALID_INPUT' }, 400)
    if (cmd.data.tenantId !== ctx.active.id)
      return reply({ error: 'TENANT_CHANGED' }, 409)
    if ('operation' in cmd.data) {
      try {
        return reply(
          await suggestStorefront(
            ctx.client,
            cmd.data,
            AbortSignal.any([request.signal, AbortSignal.timeout(30000)]),
          ),
        )
      } catch (err) {
        const problem = err instanceof Error ? err.message : ''
        if (
          [
            'ASSISTANCE_DISABLED',
            'AI_CREDITS_EXHAUSTED',
            'USAGE_QUOTA_EXCEEDED',
            'AI_CAP_REACHED',
            'ASSISTANCE_LIMIT',
            'ASSISTANCE_ALREADY_ATTEMPTED',
          ].includes(problem)
        )
          return reply({ error: problem }, 409)
        if (
          ['FORBIDDEN', 'REQUEST_CONFLICT', 'STOREFRONT_CHANGED'].includes(
            problem,
          )
        )
          throw err
        return reply({ error: 'ASSISTANCE_UNAVAILABLE' }, 503)
      }
    }
    return reply(await saveStorefront(ctx.client, cmd.data))
  } catch (err) {
    const code = err instanceof Error ? err.message : ''
    if (code === 'FORBIDDEN') return reply({ error: code }, 403)
    if (code === 'INVALID_INPUT') return reply({ error: code }, 400)
    if (code === 'STOREFRONT_CHANGED' || code === 'REQUEST_CONFLICT')
      return reply({ error: code }, 409)
    return reply({ error: 'STOREFRONT_UNCONFIRMED' }, 503)
  }
}
