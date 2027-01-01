'use client'

import Image from 'next/image'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Dictionary, Locale } from '@/lib/i18n'
import {
  asText,
  storefrontValue,
  type StorefrontState,
} from '@/lib/engine/storefront-types'
import {
  facts,
  factValue,
  outputs,
  type Fact,
  type Output,
  type Suggestion,
  type SuggestionCommand,
} from '@/lib/engine/storefront-suggestion-types'
import { itemPhotoUrl } from './item-photo-preview'

type Copy = Dictionary['suggestions']
function toggle<T>(values: T[], value: T) {
  return values.includes(value)
    ? values.filter((v) => v !== value)
    : [...values, value]
}
export function StorefrontSuggestions({
  tenantId,
  itemId,
  state,
  language,
  copy,
  d,
  onApply,
}: {
  tenantId: string
  itemId: string
  state: StorefrontState
  language: Locale
  copy: Copy
  d: Dictionary['storefront']
  onApply: (fields: Partial<Record<Output, string>>) => void
}) {
  const [photos, setPhotos] = useState<string[]>([])
  const [approved, setApproved] = useState<Fact[]>([])
  const [use, setUse] = useState<Output[]>([])
  const [omit, setOmit] = useState(false)
  const [review, setReview] = useState<{
    command: SuggestionCommand
    proposal: Suggestion
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef<AbortController | null>(null)
  useEffect(() => () => running.current?.abort(), [])
  const available = facts.filter((key) => factValue(state, language, key))
  function reset() {
    setReview(null)
    setOmit(false)
    setUse([])
    setError('')
  }
  async function request() {
    if (running.current || !photos.length) return
    const command: SuggestionCommand = review
      ? { ...review.command, operation: 'check' }
      : {
          operation: 'suggest',
          tenantId,
          itemId,
          requestId: crypto.randomUUID(),
          selection: {
            activation: state.activation,
            expected: state.version,
            gallery: state.galleryRevision,
            language,
            photoIds: photos,
            facts: approved,
          },
        }
    const task = new AbortController()
    running.current = task
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/items/' + itemId + '/storefront', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(command),
        signal: AbortSignal.any([task.signal, AbortSignal.timeout(35000)]),
      })
      const result = await response.json()
      if (task.signal.aborted) return
      if (!response.ok || result.requestId !== command.requestId) {
        const reason = result.error
        const changed = [
          'STOREFRONT_CHANGED',
          'REQUEST_CONFLICT',
          'TENANT_CHANGED',
        ].includes(reason)
        if (changed || reason === 'ASSISTANCE_DISABLED') reset()
        setError(
          changed
            ? copy.changed
            : reason === 'ASSISTANCE_DISABLED'
              ? copy.disabled
              : reason === 'USAGE_QUOTA_EXCEEDED'
                ? copy.quota
                : ['AI_CAP_REACHED', 'AI_CREDITS_EXHAUSTED'].includes(reason)
                  ? copy.credits
                  : reason === 'ASSISTANCE_LIMIT'
                    ? copy.limit
                    : copy.failed,
        )
        return
      }
      if (review) {
        if (!use.length || (review.proposal.needsMaterial && !omit)) return
        onApply(
          Object.fromEntries(
            use.map((key) => [key, review.proposal.fields[key]]),
          ),
        )
        reset()
        return
      }
      const proposal: Suggestion = result.proposal
      setUse(
        outputs.filter(
          (key) =>
            proposal.fields[key] &&
            storefrontValue(state.documents, language, state.fallback, key) ===
              undefined,
        ),
      )
      setReview({ command, proposal })
    } catch {
      if (!task.signal.aborted) setError(copy.failed)
    } finally {
      running.current = null
      setBusy(false)
    }
  }
  const proposal = review?.proposal
  return (
    <details className="sf-suggestions">
      <summary>{copy.heading}</summary>
      <fieldset disabled={busy}>
        <legend>{copy.choose}</legend>
        <div className="sf-pick">
          {state.photoIds.map((id, i) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={photos.includes(id)}
                disabled={!photos.includes(id) && photos.length >= 3}
                aria-label={d.photos + ' ' + (i + 1)}
                onChange={() => {
                  reset()
                  setPhotos(toggle(photos, id))
                }}
              />
              <Image
                src={itemPhotoUrl(tenantId, itemId, id)}
                width={72}
                height={80}
                alt=""
                unoptimized
              />
            </label>
          ))}
        </div>
        {available.length > 0 && (
          <div>
            <p>{copy.facts}</p>
            {available.map((key) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={approved.includes(key)}
                  onChange={() => {
                    reset()
                    setApproved(toggle(approved, key))
                  }}
                />
                {d[key]} · {factValue(state, language, key)}
              </label>
            ))}
          </div>
        )}
        {proposal ? (
          <>
            <p>{copy.review}</p>
            {proposal.issues.map(({ key, values }) => (
              <p className="sf-warning" key={key}>
                {copy[key]} ·{' '}
                {values.length > 1 ? copy.conflict : copy.uncertain}{' '}
                {values.join(' / ')}
              </p>
            ))}
            {outputs.map((key) => {
              const prior = asText(
                storefrontValue(state.documents, language, state.fallback, key),
              )
              return (
                proposal.fields[key] && (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={use.includes(key)}
                      onChange={() => setUse(toggle(use, key))}
                    />
                    <span>
                      <strong>{d[key]}</strong>
                      <br />
                      {proposal.fields[key]}
                      {prior && (
                        <small>
                          {copy.replace} · {prior}
                        </small>
                      )}
                    </span>
                  </label>
                )
              )
            })}
            {proposal.needsMaterial && (
              <label className="sf-warning">
                <input
                  type="checkbox"
                  checked={omit}
                  onChange={() => setOmit(!omit)}
                />
                {copy.omit}
              </label>
            )}
            <div className="sf-row">
              <Button
                type="button"
                disabled={
                  busy || !use.length || (proposal.needsMaterial && !omit)
                }
                onClick={request}
              >
                {copy.apply}
              </Button>
              <button className="text-link" type="button" onClick={reset}>
                {copy.cancel}
              </button>
            </div>
          </>
        ) : (
          <>
            <small>{copy.notice}</small>
            <Button
              type="button"
              variant="secondary"
              disabled={busy || !photos.length}
              onClick={request}
            >
              {copy.generate}
            </Button>
          </>
        )}
      </fieldset>
      {busy && <p role="status">{copy.busy}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  )
}
