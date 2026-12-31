'use client'
import { useBusyState } from '@/components/platform/work-activity'
import Image from 'next/image'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Images } from 'lucide-react'
import { browserClient } from '@/lib/supabase/client'
import {
  discardPhotoDrafts,
  photoDraftKey,
  readPhotoDraft,
} from '@/lib/intake/shopify-photo-draft'
import { ShopifyPhotoPreview } from './shopify-photo-preview'
import { useRouter } from '@/components/platform/use-working-router'
import { Button } from '@/components/ui/button'
import type { Dictionary } from '@/lib/i18n'
import {
  itemPhotoState,
  type ItemPhotoState,
} from '@/lib/engine/item-photo-types'
import { itemPhotoUrl } from './item-photo-preview'

type Pending = {
  requestId: string
  photoId: string
  action: 'add' | 'default' | 'remove'
  expected: number
  file?: File
}
export function ItemPhotoGallery({
  tenantId,
  initial,
  title,
  write,
  preview: configuredPreview,
  d,
}: {
  tenantId: string
  initial: ItemPhotoState
  title: string
  write: boolean
  preview?: { scope: string; d: Dictionary['shopifyPhotoPreview'] }
  d: Dictionary['itemPhotos']
}) {
  const [local, setState] = useState(initial)
  const state = initial.revision > local.revision ? initial : local
  const [openScope, setOpenScope] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<string | null>(null)
  const rendered = configuredPreview?.scope
  const preview = rendered === confirmed ? configuredPreview : undefined
  const scope = preview?.scope
  const showingPreview =
    !!preview && scope === openScope && state.photos.length > 0
  useEffect(() => {
    if (!rendered) {
      discardPhotoDrafts(tenantId)
      return
    }
    let pending: AbortController | undefined
    function suspend() {
      pending?.abort()
      setConfirmed(null)
    }
    // A login in another tab can replace the user without a sign-out.
    // Always check the current cookie, including after history restoration.
    async function verify() {
      suspend()
      const request = new AbortController()
      pending = request
      try {
        const response = await fetch('/api/items/photo-preview', {
          cache: 'no-store',
          signal: request.signal,
        })
        const current = response.ok ? (await response.json()).scope : null
        if (request.signal.aborted) return
        if (rendered && current === rendered) {
          discardPhotoDrafts(tenantId, rendered)
          setConfirmed(rendered)
        } else {
          setOpenScope(null)
          if (response.ok || response.status === 403)
            discardPhotoDrafts(tenantId)
        }
      } catch {
        // Keep the gallery usable and the preview hidden if verification fails.
      }
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) void verify()
    }
    window.addEventListener('pagehide', suspend)
    window.addEventListener('pageshow', restore)
    const { data } = browserClient().auth.onAuthStateChange(
      (event, session) => {
        if (event === 'SIGNED_OUT' || !session) {
          suspend()
          discardPhotoDrafts()
          setOpenScope(null)
        } else void verify()
      },
    )
    return () => {
      pending?.abort()
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('pageshow', restore)
      data.subscription.unsubscribe()
    }
  }, [rendered, tenantId])
  const [busy, setBusy] = useBusyState(false),
    [pending, setPending] = useState<Pending | null>(null)
  const [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [reload, setReload] = useState(false)
  const [failed, setFailed] = useState<string[]>([])
  const [fileName, setFileName] = useState('')
  useEffect(() => {
    if (!scope) return
    const key = photoDraftKey(tenantId, scope, state.itemId)
    try {
      const current = sessionStorage.getItem(key)
      if (!current) return
      const valid = readPhotoDraft(
        current,
        state.photos.map((photo) => photo.id),
      )
      if (!valid.length) sessionStorage.removeItem(key)
      else if (JSON.stringify(valid) !== current)
        sessionStorage.setItem(key, JSON.stringify(valid))
    } catch {
      // The preview also works without storage.
    }
  }, [scope, state, tenantId])
  const input = useRef<HTMLInputElement>(null),
    running = useRef(false)
  const router = useRouter()
  async function send(command: Pending) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError('')
    setMessage('')
    setPending(command)
    try {
      const params = new URLSearchParams({
        tenantId,
        requestId: command.requestId,
        photoId: command.photoId,
        expected: String(command.expected),
        action: command.action,
      })
      const response = await fetch(
        `/api/items/${state.itemId}/photos?${params}`,
        {
          method: 'POST',
          body: command.file,
          signal: AbortSignal.timeout(20000),
        },
      )
      const body = await response.json()
      if (!response.ok) {
        const code = String(body.error)
        if (
          [
            'ITEM_PHOTOS_CHANGED',
            'TENANT_CHANGED',
            'REQUEST_CONFLICT',
            'AUTH_REQUIRED',
            'FORBIDDEN',
          ].includes(code)
        ) {
          setReload(true)
          setError(d.changed)
        } else if (
          [
            'INVALID_IMAGE',
            'IMAGE_TOO_LARGE',
            'PHOTO_LIMIT',
            'PHOTO_NOT_FOUND',
            'ITEM_NOT_FOUND',
          ].includes(code)
        ) {
          setError((d.errors as Record<string, string>)[code] ?? d.failed)
          setPending(null)
        } else setError(d.unconfirmed)
        return
      }
      const next = itemPhotoState.safeParse(body.state)
      if (
        body.requestId !== command.requestId ||
        !next.success ||
        next.data.itemId !== state.itemId ||
        next.data.revision < command.expected + 1
      )
        throw new Error('UNCONFIRMED')
      setState(next.data)
      setPending(null)
      setMessage(d.saved)
      if (input.current) input.current.value = ''
      setFileName('')
      router.refresh()
    } catch {
      setError(d.unconfirmed)
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  function change(action: Pending['action'], photoId: string, file?: File) {
    void send({
      action,
      photoId,
      file,
      requestId: crypto.randomUUID(),
      expected: state.revision,
    })
  }
  const locked = busy || !!pending
  const heading =
    preview && state.photos.length > 0 ? (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2>
          {showingPreview ? preview.d.title : d.title}
          {!showingPreview && (
            <span className="item-photo-count"> {state.photos.length}/20</span>
          )}
        </h2>
        <Button
          type="button"
          variant="secondary"
          disabled={locked}
          onClick={() => setOpenScope(showingPreview ? null : preview.scope)}
        >
          {showingPreview ? (
            <ArrowLeft size={17} aria-hidden />
          ) : (
            <Images size={17} aria-hidden />
          )}
          {showingPreview ? preview.d.back : preview.d.title}
        </Button>
      </div>
    ) : (
      <h2>
        {d.title}{' '}
        <span className="item-photo-count">{state.photos.length}/20</span>
      </h2>
    )
  if (preview && showingPreview) {
    return (
      <section
        className="card intake-form item-photo-gallery"
        aria-label={d.title}
      >
        {heading}
        <ShopifyPhotoPreview
          key={state.revision}
          storageKey={photoDraftKey(tenantId, preview.scope, state.itemId)}
          tenantId={tenantId}
          itemId={state.itemId}
          photoIds={state.photos.map((p) => p.id)}
          d={preview.d}
        />
      </section>
    )
  }
  return (
    <section
      className="card intake-form item-photo-gallery"
      aria-label={d.title}
    >
      {heading}
      <p>{d.hint}</p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {pending &&
        !busy &&
        (reload ? (
          <Button type="button" onClick={() => window.location.reload()}>
            {d.reload}
          </Button>
        ) : (
          <Button type="button" onClick={() => void send(pending)}>
            {d.retry}
          </Button>
        ))}
      {state.photos.length === 0 && <p>{d.empty}</p>}
      <div className="item-photo-grid">
        {state.photos.map((photo, index) => (
          <figure
            key={photo.id}
            data-default={photo.id === state.defaultPhotoId}
          >
            {failed.includes(photo.id) ? (
              <p>
                {d.loadFailed}
                <button
                  type="button"
                  className="text-link"
                  onClick={() =>
                    setFailed(failed.filter((id) => id !== photo.id))
                  }
                >
                  {d.retry}
                </button>
              </p>
            ) : (
              <Image
                src={itemPhotoUrl(tenantId, state.itemId, photo.id)}
                alt={`${title} · ${index + 1}`}
                width={320}
                height={240}
                unoptimized
                onError={() => setFailed([...failed, photo.id])}
              />
            )}
            <figcaption>
              {photo.id === state.defaultPhotoId ? (
                <strong>{d.defaultPhoto}</strong>
              ) : write ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={locked}
                  onClick={() => change('default', photo.id)}
                >
                  {d.setDefault}
                </Button>
              ) : null}
              {write && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={locked}
                  onClick={() => change('remove', photo.id)}
                >
                  {d.remove}
                </Button>
              )}
            </figcaption>
          </figure>
        ))}
      </div>
      {write && (
        <div className="field relative">
          <div className="item-photo-picker">
            <Button
              type="button"
              variant="secondary"
              disabled={locked || state.photos.length >= 20}
              onClick={() => input.current?.click()}
            >
              {d.add}
            </Button>
            <span>{fileName || d.noFile}</span>
          </div>
          <input
            className="sr-only"
            aria-hidden="true"
            tabIndex={-1}
            aria-label={d.add}
            id="item-photo-file"
            ref={input}
            type="file"
            accept="image/jpeg,image/png"
            disabled={locked || state.photos.length >= 20}
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (!file) return
              setFileName(file.name)
              if (file.size > 3 * 1024 * 1024) {
                setError(d.errors.IMAGE_TOO_LARGE)
                e.target.value = ''
                setFileName('')
                return
              }
              change('add', crypto.randomUUID(), file)
            }}
          />
          <small>{busy ? d.busy : d.fileHint}</small>
        </div>
      )}
    </section>
  )
}
