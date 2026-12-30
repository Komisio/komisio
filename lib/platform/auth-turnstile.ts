import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { boundedJson } from '../http/bounded-json'

type Env = Record<string, string | undefined>
const input = z.strictObject({
  email: z.string().trim().max(254).pipe(z.email()),
  action: z.enum(['signup', 'recovery']),
  token: z.string().trim().min(1).max(2048),
})

// undefined means opt-out. An incomplete installation must never silently
// fall back to unprotected delivery. Test keys must never work on public hosts.
export function authSiteKey(env: Env = process.env) {
  const site = env.KOMISIO_TURNSTILE_SITE_KEY?.trim()
  const secret = env.KOMISIO_TURNSTILE_SECRET_KEY?.trim()
  if (!site && !secret) return undefined
  if (
    !site ||
    !secret ||
    !env.NEXT_PUBLIC_APP_URL ||
    !env.KOMISIO_AUTH_EMAIL_HOOK_SECRET ||
    env.KOMISIO_AUTH_EMAIL_HOOK_ENABLED !== 'true'
  )
    return ''
  const host = new URL(env.NEXT_PUBLIC_APP_URL).hostname
  if (
    !['localhost', '127.0.0.1'].includes(host) &&
    [site, secret].some((key) => /^[123]x0{10}/.test(key))
  )
    return ''
  return site
}

function signature(env: Env, email: string, action: string, receipt: string) {
  return createHmac('sha256', env.KOMISIO_AUTH_EMAIL_HOOK_SECRET!)
    .update(
      JSON.stringify([
        'komisio-turnstile-v1',
        env.NEXT_PUBLIC_APP_URL,
        email.trim().toLowerCase(),
        action,
        receipt,
      ]),
    )
    .digest('base64url')
}

// Keep passwords and PKCE in the Auth client. Only the challenge token is
// sent to Cloudflare. Neither it nor the address belongs in the redirect.
export async function verifyChallenge(
  request: Request,
  env: Env = process.env,
  send: typeof fetch = fetch,
) {
  const reply = (status: number, body: object = {}) =>
    Response.json(body, {
      status,
      headers: { 'Cache-Control': 'private, no-store' },
    })
  if (!authSiteKey(env)) return reply(503)
  const app = new URL(env.NEXT_PUBLIC_APP_URL!)
  if (request.headers.get('origin') !== app.origin) return reply(403)
  const parsed = input.safeParse(await boundedJson(request).catch(() => null))
  if (!parsed.success) return reply(400)
  const { email, action, token } = parsed.data
  try {
    const response = await send(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        body: new URLSearchParams({
          secret: env.KOMISIO_TURNSTILE_SECRET_KEY!.trim(),
          response: token,
        }),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
      },
    )
    if (!response.ok) return reply(503)
    const result = await response.json()
    if (
      result?.success !== true ||
      result.action !== action ||
      result.hostname !== app.hostname
    )
      return reply(403)
    // Use the same delivery id even if two concurrent verifications race.
    const id = createHash('sha256').update(token).digest('base64url')
    const receipt = id + '.' + Date.now()
    return reply(200, {
      receipt: receipt + '.' + signature(env, email, action, receipt),
    })
  } catch {
    return reply(503)
  }
}

export function authDeliveryId(
  env: Env,
  email: string,
  action: string,
  destination: URL,
) {
  if (
    !authSiteKey(env) ||
    destination.origin !== new URL(env.NEXT_PUBLIC_APP_URL!).origin ||
    destination.pathname !== '/auth/callback' ||
    destination.username ||
    destination.password ||
    destination.searchParams.getAll('verification').length !== 1
  )
    return null
  const proof = destination.searchParams.get('verification')!
  const parts = /^([\w-]{43})\.(\d{13})\.([\w-]{43})$/.exec(proof)
  if (!parts) return null
  const [, id, time, mac] = parts
  const age = Date.now() - Number(time)
  if (age < -5000 || age > 30000) return null
  const expected = signature(env, email, action, id + '.' + time)
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null
  return 'turnstile-' + id
}
