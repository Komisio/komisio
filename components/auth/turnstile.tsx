'use client'

import { useEffect, useRef, useState } from 'react'
import { dictionary, intlLocale, type Locale } from '@/lib/i18n'

type Turnstile = {
  render: (node: HTMLElement, options: Record<string, unknown>) => string
  remove: (id: string) => void
}

export function TurnstileCheck({
  siteKey,
  action,
  locale,
  onToken,
  verified,
}: {
  siteKey: string
  action: 'signup' | 'recovery'
  locale: Locale
  onToken: (token: string) => void
  verified: boolean
}) {
  const d = dictionary(locale)
  const container = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(!siteKey)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!siteKey) return
    const node = container.current!
    const provider = () =>
      (window as Window & { turnstile?: Turnstile }).turnstile
    let widget: string | undefined
    let active = true
    let script: HTMLScriptElement | undefined
    const fail = () => {
      if (!active) return
      active = false
      onToken('')
      setFailed(true)
    }
    const timer = window.setTimeout(fail, 90000)
    const render = () => {
      if (!active) return
      const api = provider()
      if (!api) return fail()
      try {
        widget = api.render(node, {
          sitekey: siteKey,
          action,
          size: 'flexible',
          appearance: 'interaction-only',
          language: intlLocale(locale).split('-')[0],
          'response-field': false,
          retry: 'never',
          'refresh-expired': 'never',
          'refresh-timeout': 'never',
          callback: (token: string) => {
            if (!active) return
            clearTimeout(timer)
            onToken(token)
          },
          'expired-callback': fail,
          'timeout-callback': fail,
          'error-callback': fail,
        })
      } catch {
        fail()
      }
    }
    if (provider()) render()
    else {
      script = document.createElement('script')
      script.src =
        'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      script.async = true
      script.onload = render
      script.onerror = fail
      document.head.appendChild(script)
    }
    return () => {
      active = false
      clearTimeout(timer)
      if (widget !== undefined) provider()?.remove(widget)
      if (!provider()) script?.remove()
    }
  }, [siteKey, action, locale, onToken, retry])
  return (
    <>
      <div ref={container} hidden={failed} />
      {failed ? (
        <p className="notice" role="alert">
          {d.verificationFailed}{' '}
          {siteKey && (
            <button
              className="text-link"
              type="button"
              onClick={() => {
                setFailed(false)
                setRetry((v) => v + 1)
              }}
            >
              {d.retry}
            </button>
          )}
        </p>
      ) : (
        !verified && (
          <p role="status">
            <small>{d.verificationPending}</small>
          </p>
        )
      )}
    </>
  )
}

export async function verifiedRedirect(
  redirect: string,
  email: string,
  action: 'signup' | 'recovery',
  token: string,
) {
  const response = await fetch('/api/auth/turnstile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, action, token }),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw new Error('Verification failed')
  const { receipt } = await response.json()
  if (!receipt || typeof receipt !== 'string')
    throw new Error('Verification failed')
  const url = new URL(redirect)
  url.searchParams.set('verification', receipt)
  return url.href
}
