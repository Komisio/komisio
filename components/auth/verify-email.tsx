'use client'

import { useEffect, useRef } from 'react'
import { authVerifyTarget, verification } from '@/lib/platform/auth-email-link'
import { safeNext } from '@/lib/platform/validation'

export function VerifyEmail() {
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    const params = new URLSearchParams(location.hash.slice(1))
    history.replaceState(history.state, '', location.pathname)
    const parsed = verification.safeParse(Object.fromEntries(params))
    const failed = () => location.replace('/login?error=callback')
    if (!parsed.success || params.size !== 3) return failed()
    const input = parsed.data
    if (!input.token.startsWith('pkce_')) {
      // Legacy implicit flows must keep session fragments in the browser.
      location.replace(
        authVerifyTarget(
          location.origin,
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          input,
        ).href,
      )
      return
    }
    void fetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      cache: 'no-store',
      redirect: 'error',
    })
      .then(async (response) => {
        if (!response.ok) return failed()
        const { code } = await response.json()
        if (!code) return failed()
        const callback = new URL('/auth/callback', location.origin)
        callback.searchParams.set('next', safeNext(input.next))
        callback.searchParams.set('code', code)
        location.replace(callback.href)
      })
      .catch(failed)
  }, [])
  return null
}
