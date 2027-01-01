'use client'

import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Dictionary } from '@/lib/i18n'
import type { StorefrontState } from '@/lib/engine/storefront-types'
import type { Choices, ListingReview } from '@/lib/engine/shopify-listing-types'

export function ShopifyListing({
  tenantId,
  itemId,
  state,
  d,
  copy,
}: {
  tenantId: string
  itemId: string
  state: StorefrontState
  d: Dictionary['storefront']
  copy: Dictionary['listingSync']
}) {
  const [review, setReview] = useState<ListingReview | null>(null)
  const [choices, setChoices] = useState<Choices>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const running = useRef(false)
  async function send(apply: boolean) {
    if (running.current || (apply && (!review || !Object.keys(choices).length)))
      return
    running.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await fetch(
        '/api/items/' + itemId + '/storefront/shopify',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            tenantId,
            itemId,
            activation: state.activation,
            version: state.version,
            gallery: state.galleryRevision,
            language: state.listingLanguage,
            ...(apply
              ? { action: 'apply', review: review?.review, choices }
              : { action: 'review' }),
          }),
          signal: AbortSignal.timeout(60000),
        },
      )
      const body = await result.json()
      if (!result.ok) {
        setReview(null)
        const reason = body.error
        setError(
          reason === 'SHOPIFY_LISTING_CHANGED'
            ? copy.changed
            : reason === 'SHOPIFY_LISTING_PENDING'
              ? copy.pending
              : reason === 'SHOPIFY_LISTING_MISSING' ||
                  reason === 'SHOPIFY_LISTING_UNVERIFIED'
                ? copy.missing
                : reason === 'SHOPIFY_LISTING_DISABLED' ||
                    reason === 'SHOPIFY_PAUSED'
                  ? copy.disabled
                  : copy.failed,
        )
        return
      }
      setReview(body)
      if (apply) setMessage(copy.done)
    } catch {
      setReview(null)
      setError(copy.failed)
    } finally {
      setChoices({})
      running.current = false
      setBusy(false)
    }
  }
  return (
    <section className="sf-listing" aria-label={copy.heading}>
      <header className="sf-row">
        <h3>{copy.heading}</h3>
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => send(false)}
        >
          {copy.compare}
        </Button>
      </header>
      {busy && <p role="status">{copy.busy}</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {review &&
        (!review.rows.length ? (
          <p>{copy.equal}</p>
        ) : (
          <>
            <p>{copy.hint}</p>
            <ListingComparison
              review={review}
              busy={busy}
              choices={choices}
              setChoices={setChoices}
              d={d}
              copy={copy}
            />
            <footer className="sf-row">
              <button
                className="text-link"
                type="button"
                disabled={busy}
                onClick={() => setChoices({})}
              >
                {copy.clear}
              </button>
              <Button
                type="button"
                disabled={busy || !Object.keys(choices).length}
                onClick={() => send(true)}
              >
                {copy.apply}
              </Button>
            </footer>
          </>
        ))}
    </section>
  )
}

export function ListingComparison({
  review,
  busy,
  choices,
  setChoices,
  d,
  copy,
}: {
  review: ListingReview
  busy: boolean
  choices: Choices
  setChoices: (value: Choices) => void
  d: Dictionary['storefront']
  copy: Dictionary['listingSync']
}) {
  return (
    <>
      {' '}
      {review.rows.map(
        ({ field, current, proposed, locked, conflict, competing }) => (
          <fieldset key={field} disabled={busy} className="sf-compare">
            <legend>{d[field]}</legend>
            {conflict && (
              <strong>{competing ? copy.competing : copy.conflict}</strong>
            )}
            <div>
              <label>
                <span>
                  <input
                    name={'choice-' + field}
                    type="radio"
                    checked={choices[field] === 'keep'}
                    onChange={() => setChoices({ ...choices, [field]: 'keep' })}
                  />
                  {copy.keep}
                </span>
                <pre>{current || copy.empty}</pre>
              </label>
              <label>
                <span>
                  <input
                    name={'choice-' + field}
                    type="radio"
                    disabled={locked}
                    checked={choices[field] === 'write'}
                    onChange={() =>
                      setChoices({ ...choices, [field]: 'write' })
                    }
                  />
                  {copy.write}
                </span>
                <pre>{proposed}</pre>
              </label>
            </div>
            {locked && <small>{copy.locked}</small>}
          </fieldset>
        ),
      )}
    </>
  )
}
