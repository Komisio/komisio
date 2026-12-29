'use client'
import { useBusyState } from '@/components/platform/work-activity'
import { useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import type { Dictionary } from '@/lib/i18n'
import type { PlanStatus } from '@/lib/engine/plans'

/** Subscribe through Stripe Checkout, or open the customer portal; owner only. */
export function BillingActions({
  tenantId,
  status,
  configured,
  outcome,
  d,
  vatHint,
  purchaseLinks,
}: {
  tenantId: string
  status: PlanStatus
  configured: boolean
  outcome: string | null
  d: Dictionary['plans']
  vatHint?: string
  purchaseLinks?: ReactNode
}) {
  const running = useRef(false)
  const [busy, setBusy] = useBusyState(false)
  const [error, setError] = useState('')
  const errors = d.errors as Record<string, string>
  async function go(action: 'checkout' | 'portal') {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      const r = await fetch('/api/billing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId, action }),
      })
      const body = await r.json()
      if (!r.ok || typeof body.url !== 'string') {
        setError(
          body.error === 'BILLING_COUNTRY_REQUIRED'
            ? d.hosted.country
            : ['SUBSCRIPTION_EXISTS', 'CHECKOUT_PENDING'].includes(body.error)
              ? d.hosted.pending
              : (errors[body.error] ?? errors.REQUEST_FAILED),
        )
        return
      }
      window.location.assign(body.url)
    } catch {
      setError(errors.REQUEST_FAILED)
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  const onStripe = status.provider === 'stripe'
  const canSubscribe = status.hosted
    ? !!status.country && ['trial', 'free'].includes(status.state)
    : !onStripe && ['trial', 'read_only', 'active'].includes(status.state)
  return (
    <div>
      {outcome === 'success' && (
        <p role="status">
          {status.hosted ? d.hosted.received : d.checkoutSuccess}
        </p>
      )}
      {outcome === 'cancelled' && <p role="status">{d.checkoutCancelled}</p>}
      {status.hosted && !canSubscribe && !onStripe ? null : !configured ? (
        <p>
          <small>{d.notConfigured}</small>
        </p>
      ) : (
        <>
          {canSubscribe && vatHint && <p id="plan-vat-hint">{vatHint}</p>}
          <div className="row wrap">
            {canSubscribe && (
              <Button
                type="button"
                disabled={busy}
                aria-describedby={vatHint ? 'plan-vat-hint' : undefined}
                onClick={() => void go('checkout')}
              >
                {busy
                  ? d.busy
                  : status.hosted
                    ? d.hosted.subscribe
                    : d.subscribe}
              </Button>
            )}
            {onStripe && (
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => void go('portal')}
              >
                {busy ? d.busy : d.manageSubscription}
              </Button>
            )}
          </div>
        </>
      )}
      {purchaseLinks}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
