'use client'

import { useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { useRouter } from '@/components/platform/use-working-router'
import type { Dictionary } from '@/lib/i18n'
import type { MailReport } from '@/lib/engine/sale-summary-mail'

export function SaleSummaryEmail({
  tenant,
  sale,
  d,
  busyLabel,
}: {
  tenant: string
  sale: string
  d: Dictionary['saleSummary']['mail']
  busyLabel: string
}) {
  const router = useRouter()
  const sending = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<MailReport | 'limit' | null>(null)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current || !input.current) return
    const recipient = input.current.value.trim()
    input.current.value = ''
    sending.current = true
    setBusy(true)
    setResult(null)
    try {
      const response = await fetch('/api/sales/summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant,
          sale,
          recipient,
          requestId: crypto.randomUUID(),
        }),
        redirect: 'error',
        cache: 'no-store',
      })
      const { status } = await response.json()
      setResult(
        response.ok && status === 'sent'
          ? 'sent'
          : response.status === 429
            ? 'limit'
            : status === 'failed'
              ? 'failed'
              : 'unconfirmed',
      )
    } catch {
      setResult('unconfirmed')
    } finally {
      setBusy(false)
      sending.current = false
      router.refresh()
    }
  }
  return (
    <details
      className="sale-return"
      onToggle={(event) => {
        if (!event.currentTarget.open && input.current) input.current.value = ''
      }}
    >
      <summary>{d.title}</summary>
      <form autoComplete="off" onSubmit={submit}>
        <div className="field">
          <label htmlFor="sale-mail">{d.recipient}</label>
          <input
            id="sale-mail"
            ref={input}
            type="email"
            required
            autoComplete="off"
            maxLength={254}
            aria-describedby="sale-mail-privacy"
            disabled={busy}
            onChange={() => setResult(null)}
          />
          <p className="muted" id="sale-mail-privacy">
            {d.privacy}
          </p>
        </div>
        <Button type="submit" disabled={busy}>
          {busy ? busyLabel : d.send}
        </Button>
        {result && (
          <p role={result === 'sent' ? 'status' : 'alert'}>{d[result]}</p>
        )}
      </form>
    </details>
  )
}
