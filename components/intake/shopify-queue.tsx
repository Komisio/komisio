'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Dictionary } from '@/lib/i18n'
import type { Choices, ListingReview } from '@/lib/engine/shopify-listing-types'
import {
  queueStates,
  type QueueFilter,
  type QueueRow,
} from '@/lib/engine/shopify-queue-types'
import { ListingComparison } from './shopify-listing'
import './storefront-editor.css'
import './shopify-queue.css'

type Page = { rows: QueueRow[]; next: string | null }
export function ShopifyQueue({
  tenantId,
  initial,
  d,
  fields,
  copy,
}: {
  tenantId: string
  initial: Page
  d: Dictionary['listingQueue']
  fields: Dictionary['storefront']
  copy: Dictionary['listingSync']
}) {
  const [page, setPage] = useState(initial)
  const [filter, setFilter] = useState<QueueFilter>('all')
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [issue, setIssue] = useState('')
  const [review, setReview] = useState<{
    id: string
    data: ListingReview
  } | null>(null)
  const [choices, setChoices] = useState<Choices>({})
  const [stopping, setStopping] = useState(false)
  const active = useRef(false),
    stop = useRef(false)
  useEffect(
    () => () => {
      stop.current = true
    },
    [],
  )
  const runnable = (r: QueueRow) =>
    r.mine && ['approved', 'retry'].includes(r.state)
  const eligible = page.rows.filter(runnable)
  async function send(command: object) {
    const response = await fetch('/api/intake/shopify-queue', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId, ...command }),
      signal: AbortSignal.timeout(90000),
    })
    if (!response.ok) throw new Error()
    return response.json()
  }
  async function start(work: () => Promise<void>) {
    if (active.current) return
    active.current = true
    setBusy(true)
    setIssue('')
    setProgress('')
    setStopping(false)
    stop.current = false
    setReview(null)
    setChoices({})
    try {
      await work()
    } catch {
      setIssue(d.uncertain)
    } finally {
      active.current = false
      setBusy(false)
    }
  }
  function refresh(nextFilter: QueueFilter, after: string | null = null) {
    return start(async () => {
      const result = await send({ action: 'page', filter: nextFilter, after })
      setPage(result)
      setFilter(nextFilter)
      setSelected([])
    })
  }
  function update(r: QueueRow, change: Partial<QueueRow>) {
    setPage((p) => ({
      ...p,
      rows: p.rows.map((row) =>
        row.itemId === r.itemId ? { ...row, reason: null, ...change } : row,
      ),
    }))
    setSelected((ids) => ids.filter((id) => id !== r.itemId))
  }
  function decide(row: QueueRow, action: 'approve' | 'compare' | 'cancel') {
    return start(async () => {
      const result = await send({
        action,
        itemId: row.itemId,
        step: row.step,
        ...(action === 'compare' ? { version: row.version } : {}),
        ...(action === 'approve'
          ? { choices, review: review?.data.review }
          : {}),
      })
      if (result.error) {
        const key = result.error as keyof typeof d
        setIssue(
          (row.title ?? row.itemId.slice(0, 8)) +
            ' · ' +
            (d[key] ?? d.uncertain) +
            (key === 'changed' ? ' · ' + d.refresh : ''),
        )
      } else if (action === 'compare')
        setReview({ id: row.itemId, data: result })
      else update(row, { state: result.state, step: result.step, mine: true })
    })
  }
  function run() {
    const batch = eligible.filter((r) => selected.includes(r.itemId))
    return start(async () => {
      let n = 0
      for (const row of batch) {
        if (stop.current) break
        setProgress(
          n +
            1 +
            ' / ' +
            batch.length +
            ' · ' +
            (row.title ?? row.itemId.slice(0, 8)),
        )
        try {
          const result = await send({
            action: 'run',
            itemId: row.itemId,
            step: row.step,
          })
          update(row, result)
          n++
          if (result.state === 'retry') break
        } catch {
          // Never assume a timed-out request failed. The server may still be writing.
          update(row, { state: 'held', reason: 'uncertain' })
          setIssue(d.uncertain)
          break
        }
      }
      setProgress(d.processed + ' ' + n + ' / ' + batch.length)
    })
  }
  return (
    <section className="sf-editor sq-panel" aria-label={d.heading}>
      <h3>{d.heading}</h3>
      <p>{d.hint}</p>
      <div className="sq-tools">
        <select
          aria-label={d.filter}
          value={filter}
          disabled={busy}
          onChange={(e) => refresh(e.target.value as QueueFilter)}
        >
          <option value="all">{d.all}</option>
          {queueStates.map((state) => (
            <option key={state} value={state}>
              {d[state]}
            </option>
          ))}
        </select>
        <button
          className="text-link"
          type="button"
          disabled={busy}
          onClick={() => refresh(filter)}
        >
          {d.refresh}
        </button>
        {eligible.length > 0 && (
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={selected.length === eligible.length}
              onChange={(e) =>
                setSelected(
                  e.target.checked ? eligible.map((r) => r.itemId) : [],
                )
              }
            />
            {d.select}
          </label>
        )}
        <Button type="button" disabled={busy || !selected.length} onClick={run}>
          {d.run} ({selected.length})
        </Button>
        {busy && progress && (
          <Button
            type="button"
            variant="secondary"
            disabled={stopping}
            onClick={() => {
              stop.current = true
              setStopping(true)
            }}
          >
            {d.stop}
          </Button>
        )}
      </div>
      {(progress || busy) && <p role="status">{progress || copy.busy}</p>}
      {issue && <p role="alert">{issue}</p>}
      {!page.rows.length && !page.next && <p>{d.empty}</p>}
      {page.rows.map((row) => {
        const id = row.itemId,
          name = row.title ?? id.slice(0, 8)
        const ready = ['approved', 'retry'].includes(row.state)
        return (
          <article aria-label={name} key={id}>
            <div className="sq-item">
              <div>
                {runnable(row) && (
                  <input
                    aria-label={name}
                    disabled={busy}
                    type="checkbox"
                    checked={selected.includes(id)}
                    onChange={(e) =>
                      setSelected((ids) =>
                        e.target.checked
                          ? [...ids, id]
                          : ids.filter((k) => k !== id),
                      )
                    }
                  />
                )}
                <Link
                  href={'/intake/items/' + id + '#item-storefront'}
                  className="text-link"
                >
                  {name}
                </Link>
                <small>
                  {' '}
                  · v{row.version} · {id.slice(0, 8)}
                </small>
              </div>
              <div>
                <strong>{d[row.state]}</strong>
                {row.reason && <p>{d[row.reason]}</p>}
                {ready && !row.mine && <p>{d.other}</p>}
              </div>
              <div className="sq-tools">
                {ready && (
                  <button
                    type="button"
                    className="text-link"
                    disabled={busy}
                    onClick={() => decide(row, 'cancel')}
                  >
                    {d.cancel}
                  </button>
                )}
                {row.state !== 'running' && row.reason !== 'incomplete' && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => decide(row, 'compare')}
                  >
                    {copy.compare}
                  </Button>
                )}
              </div>
            </div>
            {review?.id === id && (
              <div className="sf-listing">
                {!review.data.rows.length ? (
                  <p>{copy.equal}</p>
                ) : (
                  <>
                    <p>{d.choice}</p>
                    <ListingComparison
                      review={review.data}
                      choices={choices}
                      setChoices={setChoices}
                      busy={busy}
                      d={fields}
                      copy={copy}
                    />
                    <div className="sq-tools">
                      <button
                        type="button"
                        className="text-link"
                        disabled={busy}
                        onClick={() => setReview(null)}
                      >
                        {copy.clear}
                      </button>
                      <Button
                        type="button"
                        disabled={
                          busy ||
                          !Object.values(choices).includes('write') ||
                          review.data.rows.some((r) => !choices[r.field])
                        }
                        onClick={() => decide(row, 'approve')}
                      >
                        {d.approve}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )}
          </article>
        )
      })}
      {page.next && (
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => refresh(filter, page.next)}
        >
          {d.next}
        </Button>
      )}
    </section>
  )
}
