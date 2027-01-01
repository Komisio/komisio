'use client'

import { useRef, useState } from 'react'
import Image from 'next/image'
import { Check, Eye, Globe2, PenLine } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useUnsavedChanges } from '@/components/platform/navigation-warning'
import type { Dictionary, Locale } from '@/lib/i18n'
import {
  applyUpdates,
  asText,
  fieldValue,
  maxLength,
  storefrontValue,
  validField,
  type StorefrontField,
  type StorefrontState,
  type Updates,
} from '@/lib/engine/storefront-types'
import { itemPhotoUrl } from './item-photo-preview'
import { StorefrontSuggestions } from './storefront-suggestions'
import { ShopifyListing } from './shopify-listing'
import './storefront-editor.css'

type Copy = Dictionary['storefront']
type Input = Partial<
  Record<Locale, Partial<Record<StorefrontField, string | false>>>
>
const details = ['brand', 'size', 'condition', 'material'] as const
const altKey = (id: string): StorefrontField => `alt:${id}`
type Status =
  'idle' | 'saving' | 'saved' | 'conflict' | 'failure' | 'denied' | 'invalid'

export function StorefrontEditor({
  tenantId,
  itemId,
  initial,
  d,
  listing,
  suggestions,
  german,
  languages,
  locale,
}: {
  tenantId: string
  itemId: string
  initial: StorefrontState
  d: Copy
  listing: Dictionary['listingSync']
  suggestions: Dictionary['suggestions']
  german: Copy
  languages: Record<Locale, string>
  locale: Locale
}) {
  const [saved, setSaved] = useState(initial)
  const [language, setLanguage] = useState<Locale>(locale)
  const [inputs, setInputs] = useState<Input>({})
  const [status, setStatus] = useState<Status>('idle')
  const [mobilePreview, setMobilePreview] = useState(false)
  const [picture, setPicture] = useState('')
  const [retryId, setRetryId] = useState<string | null>(null)
  const running = useRef(false)
  const { photoIds, fallback } = saved
  const cover = photoIds.includes(picture) ? picture : photoIds[0]
  const updates: Updates = {}
  let firstInvalid: Locale | undefined
  for (const code of Object.keys(inputs) as Locale[]) {
    for (const [k, v] of Object.entries(inputs[code] ?? {})) {
      if (v === undefined) continue
      const key = k as StorefrontField
      const value =
        v === false ? { inherit: true as const } : fieldValue(key, v)
      if (!validField(key, value)) firstInvalid ??= code
      const old = saved.documents[code]?.[key]
      if (
        v === false
          ? old === undefined
          : JSON.stringify(value) === JSON.stringify(old)
      )
        continue
      const patch = (updates[code] ??= {})
      patch[key] = value
    }
  }
  const docs = applyUpdates(saved.documents, updates)
  const dirty = Object.keys(updates).length > 0
  useUnsavedChanges(dirty ? d.leave : null)
  const changedGallery =
    initial.galleryRevision !== saved.galleryRevision ||
    initial.fallback !== saved.fallback ||
    initial.activation !== saved.activation
  const newer =
    initial.version > saved.version ||
    (initial.version === saved.version && changedGallery)
  if (!dirty && newer) {
    setSaved(initial)
    setInputs({})
    setStatus('idle')
    setRetryId(null)
  }
  const conflict = status === 'conflict' || newer || changedGallery
  const blocked =
    conflict ||
    status === 'saving' ||
    status === 'failure' ||
    status === 'denied'
  function edit(key: StorefrontField, value: string | false) {
    setRetryId(null)
    setInputs((previous) => ({
      ...previous,
      [language]: { ...previous[language], [key]: value },
    }))
    setStatus('idle')
  }
  async function save() {
    if (running.current || !dirty || conflict) return
    if (firstInvalid) {
      setLanguage(firstInvalid)
      setMobilePreview(false)
      setStatus('invalid')
      return
    }
    running.current = true
    setStatus('saving')
    const requestId = retryId ?? crypto.randomUUID()
    setRetryId(requestId)
    try {
      const reply = await fetch('/api/items/' + itemId + '/storefront', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tenantId,
          itemId,
          activation: saved.activation,
          expected: saved.version,
          gallery: saved.galleryRevision,
          requestId,
          changes: updates,
        }),
        signal: AbortSignal.timeout(20000),
      })
      if (reply.status === 409) {
        setStatus('conflict')
        return
      }
      if (reply.status === 403 || reply.status === 401) {
        setStatus('denied')
        return
      }
      if (reply.status === 400) {
        setStatus('invalid')
        return
      }
      const result = await reply.json()
      if (
        !reply.ok ||
        result.requestId !== requestId ||
        result.version !== saved.version + 1
      )
        throw new Error()
      setSaved({ ...saved, version: result.version, documents: docs })
      setRetryId(null)
      setInputs({})
      setStatus('saved')
    } catch {
      setStatus('failure')
    } finally {
      running.current = false
    }
  }
  function field(key: StorefrontField, label: string) {
    const current = docs[language]?.[key]
    const raw = inputs[language]?.[key]
    const base = language !== fallback ? docs[fallback]?.[key] : undefined
    const inherited = current === undefined && !!base
    const value = typeof raw === 'string' ? raw : asText(current)
    const attrs = {
      id: 'web-' + key,
      lang: language === 'dk' ? 'da' : language,
      value,
      placeholder: inherited ? asText(base) : undefined,
      readOnly: blocked,
      'aria-invalid': current !== undefined && !validField(key, current),
      onChange: (
        event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => edit(key, event.target.value),
    }
    return (
      <div key={key} className="sf-field">
        <div className="sf-row">
          <label htmlFor={attrs.id}>{label}</label>
          {(key === 'description' ||
            key.startsWith('seo') ||
            [...value].length > maxLength(key) * 0.8) && (
            <small>
              {[...value].length} / {maxLength(key)}
            </small>
          )}
        </div>
        {key === 'description' || key === 'seoDescription' ? (
          <textarea {...attrs} rows={key === 'description' ? 5 : 2} />
        ) : (
          <input {...attrs} />
        )}
        {key === 'tags' && <small>{d.tagsHint}</small>}
        {attrs['aria-invalid'] && (
          <small className="sf-error">{d.invalid}</small>
        )}
        {(base || (language !== fallback && current === null)) && (
          <div className="sf-row sf-help">
            {inherited ? (
              <small>
                {d.using} {languages[fallback]}
              </small>
            ) : current === null ? (
              <small>{d.blank}</small>
            ) : null}
            {inherited ? (
              <button
                type="button"
                className="text-link"
                disabled={blocked}
                aria-label={d.clear + ' · ' + label}
                onClick={() => edit(key, '')}
              >
                {d.clear}
              </button>
            ) : (
              <button
                type="button"
                className="text-link"
                disabled={blocked}
                aria-label={d.inherit + ' · ' + label}
                onClick={() => edit(key, false)}
              >
                {d.inherit}
              </button>
            )}
          </div>
        )}
      </div>
    )
  }
  const preview = (key: StorefrontField) =>
    asText(storefrontValue(docs, 'de', fallback, key))
  const shown = (key: StorefrontField) =>
    preview(key) && docs.de?.[key] === undefined
  const fallbackUsed = Object.keys(docs[fallback] ?? {})
    .filter((k) => shown(k as StorefrontField))
    .map((k) =>
      k.startsWith('alt:')
        ? d.alt + ' ' + (photoIds.indexOf(k.slice(4)) + 1)
        : d[k as keyof typeof d],
    )
  const url = (id: string) => itemPhotoUrl(tenantId, itemId, id)
  return (
    <section
      aria-label={d.heading}
      className="sf-editor"
      data-preview={mobilePreview}
    >
      <header className="sf-row sf-head">
        <div>
          <h2>{d.heading}</h2>
          <p>{d.intro}</p>
        </div>
        <small>
          {d.version} {saved.version}
        </small>
      </header>
      <div className="sf-row sf-toolbar">
        <label>
          {d.language}
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value as Locale)}
          >
            {(Object.keys(languages) as Locale[]).map((code) => (
              <option key={code} value={code}>
                {languages[code]}
                {updates[code] ? ' *' : ''}
              </option>
            ))}
          </select>
        </label>
        <Button
          className="sf-switch"
          variant="secondary"
          type="button"
          onClick={() => setMobilePreview(!mobilePreview)}
        >
          {mobilePreview ? <PenLine size={16} /> : <Eye size={16} />}{' '}
          {mobilePreview ? d.edit : d.look}
        </Button>
      </div>
      <div className="sf-grid">
        <div className="sf-copy">
          {saved.suggestions &&
            !!photoIds.length &&
            !blocked &&
            (dirty ? (
              <small>{suggestions.save}</small>
            ) : (
              <StorefrontSuggestions
                key={[
                  tenantId,
                  itemId,
                  saved.version,
                  saved.activation,
                  saved.galleryRevision,
                  language,
                ].join('/')}
                tenantId={tenantId}
                itemId={itemId}
                state={saved}
                language={language}
                copy={suggestions}
                d={d}
                onApply={(fields) => {
                  setInputs({ [language]: fields })
                  setStatus('idle')
                  setRetryId(null)
                }}
              />
            ))}
          {field('title', d.title)}
          {field('description', d.description)}
          <div className="sf-details">
            {details.map((key) => field(key, d[key]))}
          </div>
          {field('tags', d.tags)}
          <h3>{d.photos}</h3>
          {!photoIds.length && <p>{d.missing}</p>}
          {photoIds.map((id, i) => (
            <div className="sf-alt" key={id}>
              <Image src={url(id)} width={64} height={72} alt="" unoptimized />
              {field(altKey(id), d.alt + ' ' + (i + 1))}
            </div>
          ))}
          <h3>{d.search}</h3>
          {field('seoTitle', d.seoTitle)}
          {field('seoDescription', d.seoDescription)}
        </div>
        <aside className="sf-preview" aria-label={d.preview}>
          <div className="sf-row">
            <span>
              <Globe2 size={16} aria-hidden="true" />
              {d.preview}
            </span>
            <strong>Deutsch</strong>
          </div>
          {fallbackUsed.length > 0 && (
            <small>
              {d.using} {languages[fallback]} · {fallbackUsed.join(', ')}
            </small>
          )}
          <article lang="de">
            {cover && (
              <Image
                className="sf-cover"
                unoptimized
                src={url(cover)}
                width={480}
                height={420}
                alt={preview(altKey(cover))}
              />
            )}
            {photoIds.length > 1 && (
              <div className="sf-thumbs">
                {photoIds.map((id, i) => (
                  <button
                    key={id}
                    type="button"
                    aria-label={german.photos + ' ' + (i + 1)}
                    aria-pressed={cover === id}
                    onClick={() => setPicture(id)}
                  >
                    <Image
                      unoptimized
                      src={url(id)}
                      width={44}
                      height={44}
                      alt=""
                    />
                  </button>
                ))}
              </div>
            )}
            {preview('brand') && <strong>{preview('brand')}</strong>}
            <h3>{preview('title') || german.empty}</h3>
            <p>{preview('description')}</p>
            <dl>
              {details.slice(1).map(
                (key) =>
                  preview(key) && (
                    <div key={key}>
                      <dt>{german[key]}</dt>
                      <dd>{preview(key)}</dd>
                    </div>
                  ),
              )}
            </dl>
            {preview('tags') && <small>{preview('tags')}</small>}
            {(preview('seoTitle') || preview('seoDescription')) && (
              <div className="sf-search">
                <small>{german.search}</small>
                <strong>{preview('seoTitle')}</strong>
                <p>{preview('seoDescription')}</p>
              </div>
            )}
          </article>
        </aside>
      </div>
      {saved.listingLanguage === language &&
        !blocked &&
        (dirty || !saved.version ? (
          <small>{listing.save}</small>
        ) : (
          <ShopifyListing
            key={[
              tenantId,
              itemId,
              saved.version,
              saved.activation,
              saved.galleryRevision,
              language,
            ].join('/')}
            tenantId={tenantId}
            itemId={itemId}
            state={saved}
            copy={listing}
            d={d}
          />
        ))}
      <footer className="sf-row sf-actions">
        {conflict ? (
          <>
            <p role="alert">{d.conflict}</p>
            <Button
              type="button"
              variant="secondary"
              onClick={() => window.location.reload()}
            >
              {d.reload}
            </Button>
          </>
        ) : (
          <>
            {status === 'invalid' ||
            status === 'denied' ||
            status === 'failure' ? (
              <p role="alert">{d[status]}</p>
            ) : (
              <span role="status">
                {status === 'saved' ? (
                  <>
                    <Check size={18} />
                    {d.saved}
                  </>
                ) : dirty ? (
                  d.dirty
                ) : (
                  ''
                )}
              </span>
            )}
            <Button
              type="button"
              disabled={!dirty || status === 'saving' || status === 'denied'}
              onClick={save}
            >
              {status === 'saving'
                ? d.saving
                : status === 'failure'
                  ? d.retry
                  : d.save}
            </Button>
          </>
        )}
      </footer>
    </section>
  )
}
