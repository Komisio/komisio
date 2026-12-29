'use client'
import { useBusyState } from '@/components/platform/work-activity'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Dictionary } from '@/lib/i18n'
import type {
  ConnectorScope,
  ConsentDestination,
} from '@/lib/engine/connectors'

/** The consent screen: who receives the access, which store, which scopes, allow or deny. The answer sends the browser back to the assistant. */
export function ConnectorConsent({
  clientName,
  clientId,
  redirectUri,
  codeChallenge,
  state,
  stores,
  defaultStore,
  requested,
  preselected,
  destination,
  deniedUrl,
  d,
}: {
  clientName: string
  clientId: string
  redirectUri: string
  codeChallenge: string
  state?: string
  stores: { id: string; name: string }[]
  defaultStore: string
  requested: ConnectorScope[]
  preselected: ConnectorScope[]
  destination: ConsentDestination
  deniedUrl: string
  d: Dictionary['connectors']
}) {
  const running = useRef(false)
  const [store, setStore] = useState(defaultStore)
  const [scopes, setScopes] = useState<ConnectorScope[]>(preselected)
  const [busy, setBusy] = useBusyState(false)
  const [message, setMessage] = useState('')
  const toggle = (s: ConnectorScope) =>
    setScopes((prev) =>
      prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s],
    )
  async function allow() {
    if (running.current || scopes.length === 0) return
    running.current = true
    setBusy(true)
    setMessage('')
    try {
      const r = await fetch('/api/oauth/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenantId: store,
          clientId,
          redirectUri,
          scopes,
          codeChallenge,
          ...(state !== undefined ? { state } : {}),
        }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok || typeof data.redirect !== 'string') {
        setMessage(d.failed)
        return
      }
      window.location.assign(data.redirect)
    } catch {
      setMessage(d.failed)
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return (
    <section
      className="card intake-form connector-consent"
      aria-label={d.consent.title}
    >
      <h1>{d.consent.title}</h1>
      <p>{d.consent.intro.replace('{client}', clientName)}</p>
      <div className="connector-consent-destination">
        <span>{d.consent.destination}</span>
        <strong>{destination.host}</strong>
      </div>
      {destination.kind !== 'recognized' && (
        <p
          className={
            destination.kind === 'unknown' ? 'notice notice-error' : undefined
          }
          role="note"
        >
          {destination.kind === 'local'
            ? d.consent.localDestination
            : d.consent.unknownDestination}
        </p>
      )}
      <label className="field">
        {d.consent.store}
        <select
          value={store}
          disabled={busy}
          onChange={(e) => setStore(e.target.value)}
        >
          {stores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="connector-consent-scopes">
        <legend>{d.consent.scopesHeading}</legend>
        {requested.map((s) => (
          <label key={s} className="row">
            <input
              type="checkbox"
              checked={scopes.includes(s)}
              disabled={busy}
              onChange={() => toggle(s)}
            />
            {d.scopes[s]}
          </label>
        ))}
      </fieldset>
      {preselected.length < requested.length && <p>{d.consent.proposeOff}</p>}
      <p>{d.consent.note}</p>
      <div className="row wrap">
        <Button onClick={allow} disabled={busy || scopes.length === 0}>
          {busy ? d.consent.working : d.consent.allow}
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => window.location.assign(deniedUrl)}
        >
          {d.consent.deny}
        </Button>
      </div>
      {message && <p role="alert">{message}</p>}
    </section>
  )
}
