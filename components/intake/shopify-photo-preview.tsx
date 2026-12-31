'use client'

import { useRef, useState } from 'react'
import Image from 'next/image'
import { ArrowDown, ArrowUp, Check, X } from 'lucide-react'
import type { Dictionary } from '@/lib/i18n'
import { movePhoto, readPhotoDraft } from '@/lib/intake/shopify-photo-draft'
import { itemPhotoUrl } from './item-photo-preview'
import styles from './shopify-photo-preview.module.css'

type Props = {
  tenantId: string
  itemId: string
  storageKey: string
  photoIds: string[]
  d: Dictionary['shopifyPhotoPreview']
}

// Mounted only after the user opens the preview. Neither image data nor
// storage paths are copied into the tab's draft.
export function ShopifyPhotoPreview({
  tenantId,
  itemId,
  storageKey,
  photoIds,
  d,
}: Props) {
  const choices = useRef<HTMLDivElement>(null)
  const [{ picked, volatile }, setDraft] = useState<{
    picked: readonly string[]
    volatile: boolean
  }>(() => {
    try {
      return {
        picked: readPhotoDraft(sessionStorage.getItem(storageKey), photoIds),
        volatile: false,
      }
    } catch {
      return { picked: [], volatile: true }
    }
  })
  function update(next: readonly string[]) {
    if (next === picked) return
    try {
      if (next.length) sessionStorage.setItem(storageKey, JSON.stringify(next))
      else sessionStorage.removeItem(storageKey)
      setDraft({ picked: next, volatile: false })
    } catch {
      setDraft({ picked: next, volatile: true })
    }
  }

  const name = (id: string) =>
    d.photo.replace('{n}', String(photoIds.indexOf(id) + 1))
  const thumbnail = (id: string) => (
    <Image
      alt=""
      src={itemPhotoUrl(tenantId, itemId, id)}
      width={160}
      height={160}
      unoptimized
    />
  )
  function remove(id?: string) {
    update(id ? picked.filter((p) => p !== id) : [])
    choices.current
      ?.querySelectorAll('button')
      [id ? photoIds.indexOf(id) : 0]?.focus()
  }

  return (
    <div className={styles.preview}>
      <p className={styles.hint}>{d.hint}</p>
      <div className={styles.columns}>
        <div ref={choices} className={styles.grid}>
          {photoIds.map((id) => {
            const at = picked.indexOf(id)
            return (
              <button
                key={id}
                type="button"
                aria-label={name(id)}
                aria-pressed={at >= 0}
                onClick={() =>
                  update(
                    at < 0 ? [...picked, id] : picked.filter((p) => p !== id),
                  )
                }
              >
                {thumbnail(id)}
                {at >= 0 && (
                  <span aria-hidden="true">
                    <Check size={14} strokeWidth={3} />
                    {at + 1}
                  </span>
                )}
              </button>
            )
          })}
        </div>
        <div className={styles.selection}>
          <div className={styles.heading}>
            <strong>
              {d.order}{' '}
              <span>
                {picked.length}/{photoIds.length}
              </span>
            </strong>
            {picked.length > 0 && (
              <button
                type="button"
                className="text-link"
                onClick={() => remove()}
              >
                {d.clear}
              </button>
            )}
          </div>
          <div className="sr-only" role="status">
            {picked.length > 0
              ? d.order + ' · ' + picked.map(name).join(', ')
              : d.empty}
          </div>
          {!picked.length ? (
            <p className={styles.empty}>{d.empty}</p>
          ) : (
            <ol aria-label={d.order}>
              {picked.map((id, i) => (
                <li key={id}>
                  {thumbnail(id)}
                  <div className={styles.name}>
                    {name(id)}
                    {i === 0 ? (
                      <strong>{d.cover}</strong>
                    ) : (
                      <button
                        type="button"
                        className="text-link"
                        aria-label={d.makeCover + ' · ' + name(id)}
                        onClick={() => {
                          update(movePhoto(picked, id, 0))
                          choices.current
                            ?.querySelectorAll('button')
                            [photoIds.indexOf(id)]?.focus()
                        }}
                      >
                        {d.makeCover}
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label={d.up + ' · ' + name(id)}
                    aria-disabled={i === 0}
                    onClick={() => update(movePhoto(picked, id, i - 1))}
                  >
                    <ArrowUp size={18} />
                  </button>
                  <button
                    type="button"
                    aria-label={d.down + ' · ' + name(id)}
                    aria-disabled={i === picked.length - 1}
                    onClick={() => update(movePhoto(picked, id, i + 1))}
                  >
                    <ArrowDown size={18} />
                  </button>
                  <button
                    type="button"
                    aria-label={d.remove + ' · ' + name(id)}
                    onClick={() => remove(id)}
                  >
                    <X size={18} />
                  </button>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
      <small role={volatile ? 'alert' : undefined}>
        {volatile ? d.volatile : d.tab}
      </small>
    </div>
  )
}
