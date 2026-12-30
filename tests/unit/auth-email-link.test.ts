import { afterEach, expect, it, vi } from 'vitest'
import { POST } from '../../app/api/auth/verify/route'
import {
  authEmailLink,
  authVerifyTarget,
} from '../../lib/platform/auth-email-link'
const app = 'https://app.example.test'
const auth = 'https://auth.example.test'
const token = 'pkce_' + 'ac'.repeat(28)
const body = {
  token,
  type: 'recovery' as const,
  next: '/update-password?next=%2Faccount',
}
function request(fields: object = body, origin = app) {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', app)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', auth)
  return new Request(app + '/api/auth/verify', {
    method: 'POST',
    headers: { origin },
    body: JSON.stringify(fields),
  })
}
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
it('uses a fragment, the exact application origin and a safe nested callback', () => {
  const destination = new URL(app + '/auth/callback')
  destination.searchParams.set('next', body.next)
  destination.searchParams.set('verification', 'private-receipt')
  const link = new URL(authEmailLink(app, destination, body.type, token))
  expect(link.origin + link.pathname + link.search).toBe(app + '/auth/verify')
  expect(Object.fromEntries(new URLSearchParams(link.hash.slice(1)))).toEqual(
    body,
  )
  for (const target of [
    'https://other.example/auth/callback?next=/account',
    app + '/other?next=/account',
    app + '/auth/callback?next=//other.example',
  ]) {
    const url = new URL(authEmailLink(app, new URL(target), 'signup', token))
    expect(new URLSearchParams(url.hash.slice(1)).get('next')).toBe('/')
  }
})
it('only forwards the code from the expected Auth callback, retaining PKCE', async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(
      Response.redirect(app + '/auth/callback?code=verified&next=/other', 303),
    )
  vi.stubGlobal('fetch', send)
  expect(await (await POST(request())).json()).toEqual({ code: 'verified' })
  const [url, options] = send.mock.calls[0]
  expect(url.origin + url.pathname).toBe(auth + '/auth/v1/verify')
  expect(url.searchParams.get('token')).toBe(token)
  expect(
    new URL(url.searchParams.get('redirect_to')).searchParams.get('next'),
  ).toBe(body.next)
  expect(options.redirect).toBe('manual')
  const hostile = authVerifyTarget(app, auth, {
    ...body,
    next: '//other.example',
  })
  expect(
    new URL(hostile.searchParams.get('redirect_to')!).searchParams.get('next'),
  ).toBe('/')
})
it('fails closed without disclosing session data or following untrusted redirects', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  for (const item of [
    request({ ...body, type: 'magiclink' }),
    request({ ...body, token: 'ab'.repeat(28) }),
    request(body, auth),
    request({ ...body, redirect_to: auth }),
  ]) {
    expect((await POST(item)).ok).toBe(false)
  }
  expect(send).not.toHaveBeenCalled()
  for (const target of [
    auth + '/auth/callback?code=foreign',
    app + '/other?code=wrong',
    app + '/auth/callback?error=expired',
    app + '/auth/callback?code=x#access_token=secret',
  ]) {
    send.mockResolvedValueOnce(Response.redirect(target, 302))
    const result = await POST(request())
    expect(result.status).toBe(400)
    expect(await result.json()).toEqual({})
  }
  send.mockRejectedValueOnce(new Error('timeout'))
  expect((await POST(request())).status).toBe(503)
})
