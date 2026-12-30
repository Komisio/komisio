import { boundedJson } from '@/lib/http/bounded-json'
import { authVerifyTarget, verification } from '@/lib/platform/auth-email-link'

// Keep PKCE in Auth. Only a code for the configured callback can cross
// this boundary. Never relay an upstream URL, error body or session tokens.
export async function POST(request: Request) {
  const reply = (status: number, body: object = {}) =>
    Response.json(body, {
      status,
      headers: { 'Cache-Control': 'private, no-store' },
    })
  const app = process.env.NEXT_PUBLIC_APP_URL
  const auth = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!app || !auth || request.headers.get('origin') !== new URL(app).origin)
    return reply(403)
  const input = verification.safeParse(
    await boundedJson(request, 16384).catch(() => null),
  )
  if (!input.success || !input.data.token.startsWith('pkce_')) return reply(400)
  try {
    const response = await fetch(authVerifyTarget(app, auth, input.data), {
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    })
    const location = response.headers.get('location')
    if (!location || ![302, 303, 307].includes(response.status))
      return reply(400)
    const result = new URL(location)
    const code = result.searchParams.get('code')
    if (
      result.origin !== new URL(app).origin ||
      result.pathname !== '/auth/callback' ||
      result.hash ||
      result.searchParams.has('error') ||
      !code ||
      !/^[a-zA-Z0-9_-]{1,256}$/.test(code)
    )
      return reply(400)
    return reply(200, { code })
  } catch {
    return reply(503)
  }
}
