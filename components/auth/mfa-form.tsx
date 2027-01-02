'use client'
import { useBusyState } from '@/components/platform/work-activity'
import {
  authenticators,
  mayEnroll,
  nextAuthenticatorName,
} from '@/lib/platform/authenticators'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from '@/components/platform/use-working-router'
import { browserClient } from '@/lib/supabase/client'
import { safeNext } from '@/lib/platform/validation'
import type { Dictionary } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { Feedback } from '@/components/platform/feedback'
export function MfaForm({
  d,
  userId,
  factors,
  allowBackup = false,
  next = '/',
  enroll = false,
}: {
  d: Dictionary
  userId: string
  factors: string[]
  allowBackup?: boolean
  next?: string
  enroll?: boolean
}) {
  const [selected, setSelected] = useState(factors[0] ?? '')
  const [pending, setPending] = useState<{ id: string; qr: string } | null>(
    null,
  )
  const [busy, setBusy] = useBusyState(false)
  const [error, setError] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const router = useRouter()
  const generation = useRef(0)
  useEffect(() => {
    const {
      data: { subscription },
    } = browserClient().auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (session && session.user.id !== userId)) {
        generation.current++
        setPending(null)
        setError(d.authError)
        router.refresh()
      }
    })
    return () => subscription.unsubscribe()
  }, [userId, router, d.authError])
  const count = factors.length + Number(confirmed)
  const factor = pending?.id ?? selected
  async function currentUser() {
    const {
      data: { user },
      error,
    } = await browserClient().auth.getUser()
    if (error || !user || user.id !== userId) throw new Error('Refresh account')
    return user
  }
  async function readyToEnroll() {
    const user = await currentUser()
    const { data, error } =
      await browserClient().auth.mfa.getAuthenticatorAssuranceLevel()
    if (
      error ||
      !mayEnroll(authenticators(user), factors, allowBackup, data?.currentLevel)
    )
      throw new Error('Refresh verification')
    return user
  }
  function failed() {
    setPending(null)
    setError(d.authError)
    router.refresh()
  }
  async function start() {
    setBusy(true)
    setError('')
    try {
      const version = generation.current
      const user = await readyToEnroll()
      const { data, error } = await browserClient().auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: nextAuthenticatorName(user),
      })
      if (error) throw error
      const refreshed = await readyToEnroll()
      if (
        version !== generation.current ||
        !refreshed.factors?.some(
          (f) =>
            f.id === data.id &&
            f.status === 'unverified' &&
            f.factor_type === 'totp',
        )
      )
        throw new Error('Refresh setup')
      setPending({ id: data.id, qr: data.totp.qr_code })
    } catch {
      failed()
    } finally {
      setBusy(false)
    }
  }
  async function cancel() {
    if (!pending) return
    setBusy(true)
    setError('')
    setPending(null)
    try {
      const user = await currentUser()
      if (
        user.factors?.some(
          (f) =>
            f.id === pending.id &&
            f.status === 'unverified' &&
            f.factor_type === 'totp',
        )
      ) {
        const { error } = await browserClient().auth.mfa.unenroll({
          factorId: pending.id,
        })
        if (error) throw error
      }
    } catch {
      failed()
    } finally {
      setBusy(false)
    }
  }
  if (enroll && count && !pending)
    return (
      <>
        <p className="notice notice-success">{d.mfaEnabled}</p>
        <small>{count > 1 ? d.mfaMultiple : d.mfaRecovery}</small>
        {allowBackup && count === 1 && !confirmed && (
          <Button variant="secondary" disabled={busy} onClick={start}>
            {d.mfaAdd}
          </Button>
        )}
        <Feedback error={error} />
      </>
    )
  return (
    <>
      {!enroll && <p>{d.mfaLoginIntro}</p>}
      {enroll && !pending && <p>{d.mfaIntro}</p>}
      {enroll && !pending ? (
        <Button variant="secondary" disabled={busy} onClick={start}>
          {d.mfaEnable}
        </Button>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            setBusy(true)
            setError('')
            try {
              const fields = new FormData(e.currentTarget)
              const input = e.currentTarget.elements.namedItem('code')
              if (input instanceof HTMLInputElement) input.value = ''
              if (enroll) {
                const user = await readyToEnroll()
                if (
                  !pending ||
                  !user.factors?.some(
                    (f) =>
                      f.id === pending.id &&
                      f.factor_type === 'totp' &&
                      f.status === 'unverified',
                  )
                )
                  throw new Error('Refresh setup')
              } else if (!authenticators(await currentUser()).includes(factor))
                throw new Error('Refresh devices')
              const { error } =
                await browserClient().auth.mfa.challengeAndVerify({
                  factorId: factor,
                  code: String(fields.get('code')),
                })
              if (error?.code === 'mfa_verification_failed') {
                setError(d.authError)
                return
              }
              if (error) throw error
              if (enroll) {
                setPending(null)
                setConfirmed(true)
                router.refresh()
              } else {
                router.push(
                  `/auth/landing?next=${encodeURIComponent(safeNext(next))}`,
                )
                router.refresh()
              }
            } catch {
              failed()
            } finally {
              setBusy(false)
            }
          }}
        >
          {!enroll && factors.length > 1 && (
            <div className="field">
              <label htmlFor="mfa-choice">{d.mfaChoose}</label>
              <select
                id="mfa-choice"
                value={selected}
                disabled={busy}
                onChange={(e) => {
                  setSelected(e.target.value)
                  setError('')
                }}
              >
                {factors.map((id, i) => (
                  <option key={id} value={id}>
                    {d.mfaDevice} {i + 1}
                  </option>
                ))}
              </select>
            </div>
          )}
          {pending && (
            <>
              <p>{factors.length ? d.mfaBackupScan : d.mfaScan}</p>
              {/* Keep the Auth SVG data URI in the browser: it contains the enrollment secret. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className="qr"
                src={pending.qr}
                alt={d.mfaScan}
                width={200}
                height={200}
              />
            </>
          )}
          <div className="field">
            <label htmlFor="mfa-code">{d.mfaCode}</label>
            <input
              key={factor}
              id="mfa-code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              required
              minLength={6}
              maxLength={6}
            />
          </div>
          <Button disabled={busy}>{d.mfaVerify}</Button>
          {pending && (
            <Button
              type="button"
              disabled={busy}
              variant="ghost"
              onClick={cancel}
            >
              {d.cancel}
            </Button>
          )}
        </form>
      )}
      <Feedback error={error} />
    </>
  )
}
