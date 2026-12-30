import { z } from 'zod'
import { safeNext } from './validation'

export const verification = z.strictObject({
  token: z.string().regex(/^(?:pkce_)?[a-f0-9]{56,64}$/),
  type: z.enum(['signup', 'recovery', 'invite', 'email_change']),
  next: z.string().max(12500),
})

export function authEmailLink(
  origin: string,
  destination: URL,
  type: string,
  token: string,
) {
  const link = new URL('/auth/verify', origin)
  // Rebuild the link from approved fields only. Neither the Turnstile
  // receipt nor the verification hash belongs in application request logs.
  const next =
    destination.origin === origin && destination.pathname === '/auth/callback'
      ? safeNext(destination.searchParams.get('next'))
      : '/'
  link.hash = new URLSearchParams({ token, type, next }).toString()
  return link.href
}

export function authVerifyTarget(
  app: string,
  auth: string,
  input: z.infer<typeof verification>,
) {
  const callback = new URL('/auth/callback', app)
  callback.searchParams.set('next', safeNext(input.next))
  const verify = new URL('/auth/v1/verify', auth)
  verify.search = new URLSearchParams({
    token: input.token,
    type: input.type,
    redirect_to: callback.href,
  }).toString()
  return verify
}
