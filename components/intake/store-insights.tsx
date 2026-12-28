'use client'

import { useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import { Button } from '@/components/ui/button'
import { intlLocale, type Dictionary } from '@/lib/i18n'
import type { ImageMatch, StoreInsights } from '@/lib/engine/store-insights'
import { photoLimit } from '@/lib/media/reception-photo'
import styles from './store-insights.module.css'

type Props = {
  tenant: string
  snapshot: StoreInsights
  canIndex: boolean
  owner: boolean
  configured: boolean
  lang: string
  d: Dictionary['insights']
  unknown: string
}

export function StoreInsightsView({
  tenant,
  snapshot: s,
  canIndex,
  owner,
  configured,
  lang,
  d,
  unknown,
}: Props) {
  const locale = intlLocale(lang)
  const pct = new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 0,
  })
  const money = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: s.currency,
  })
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  const [consent, agree] = useState(false)
  const [busy, setBusy] = useState<'share' | 'index' | 'search' | null>(null)
  const [error, setError] = useState<'share' | 'index' | 'search' | null>(null)
  const [progress, setProgress] = useState<{
    indexed: number
    skipped: number
  } | null>(null)
  const [matches, setMatches] = useState<ImageMatch[] | null>(null)
  const current = useRef<AbortController | null>(null)
  useEffect(() => () => current.current?.abort(), [])
  async function run(action: 'index' | 'share' | 'search', file?: File) {
    if (current.current) return
    const c = new AbortController()
    current.current = c
    setBusy(action)
    setError(null)
    const post = async (command: File | object) => {
      const raw = command instanceof File
      const response = await fetch('/api/intake/insights?tenant=' + tenant, {
        method: 'POST',
        headers: { 'Content-Type': raw ? command.type : 'application/json' },
        redirect: 'error',
        body: raw ? command : JSON.stringify(command),
        signal: AbortSignal.any([c.signal, AbortSignal.timeout(58000)]),
      })
      if (!response.ok) throw Error()
      return response.json()
    }
    try {
      if (action === 'share') {
        if (!s.shared && !consent) return
        const result = await post({ action, share: !s.shared, month: s.month })
        if (result.shared !== !s.shared) throw Error()
        window.location.reload()
      } else if (action === 'search') {
        setMatches(null)
        if (
          !file ||
          file.size > photoLimit ||
          !['image/png', 'image/jpeg'].includes(file.type)
        )
          throw Error()
        const result = await post(file)
        if (!c.signal.aborted) setMatches(result.matches)
      } else {
        let indexed = 0,
          skipped = 0,
          after: string | null = null
        setProgress({ indexed, skipped })
        setMatches(null)
        do {
          const page: {
            cursor: string | null
            indexed: number
            skipped: number
          } = await post({ action, after })
          c.signal.throwIfAborted()
          if (
            page.cursor !== null &&
            (!page.cursor || (after && page.cursor <= after))
          )
            throw Error()
          after = page.cursor
          indexed += page.indexed
          skipped += page.skipped
          setProgress({ indexed, skipped })
        } while (after)
      }
    } catch {
      if (!c.signal.aborted) setError(action)
    } finally {
      current.current = null
      setBusy(null)
    }
  }
  return (
    <div className={styles.view}>
      {s.images && configured && (
        <section aria-busy={busy === 'index' || busy === 'search'}>
          <h2>{d.images}</h2>
          <p id="image-hint">{d.hint}</p>
          <div className={styles.controls}>
            <label className={styles.upload}>
              {d.upload}
              <input
                type="file"
                accept="image/png,image/jpeg"
                aria-describedby="image-hint"
                disabled={!!busy}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) void run('search', file)
                }}
              />
            </label>
            {canIndex && (
              <Button
                type="button"
                variant="secondary"
                disabled={!!busy}
                onClick={() => void run('index')}
              >
                {d.index}
              </Button>
            )}
            {(busy === 'index' || busy === 'search') && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => current.current?.abort()}
              >
                {d.stop}
              </Button>
            )}
          </div>
          <div role="status">
            {progress && (
              <p>
                {d.indexed} {progress.indexed} · {d.skipped} {progress.skipped}
              </p>
            )}
            {busy === 'search' && <progress aria-label={d.images} />}
            {matches && <p>{matches.length ? d.review : d.none}</p>}
          </div>
          {(error === 'search' || error === 'index') && (
            <p role="alert">
              {d.error} {error === 'search' && d.hint}
            </p>
          )}
          {!!matches?.length && (
            <ul className={styles.matches}>
              {matches.map((row) => (
                <li key={row.id}>
                  <a href={'/intake/items/' + row.id}>
                    <Image
                      src={
                        '/api/items/' +
                        row.id +
                        '/photos?tenant=' +
                        tenant +
                        '&photo=' +
                        row.photo
                      }
                      alt=""
                      width={196}
                      height={196}
                      unoptimized
                    />
                    {row.title || 'I-' + row.id.slice(0, 8).toUpperCase()}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <section>
        <h2>{d.outlook}</h2>
        <p>{d.method}</p>
        {!s.categories.length && <p>{d.thin}</p>}
        {s.categories.map((row) => {
          const next = row.category ? row.forecast : null
          const status =
            next === null
              ? 'thin'
              : next > row.stock
                ? 'more'
                : row.stock > next * 2
                  ? 'hold'
                  : 'steady'
          return (
            <article className={styles.row} key={row.category}>
              <header>
                <h3>{row.category || unknown}</h3>
                <span data-state={status}>{d[status]}</span>
              </header>
              <dl>
                {[
                  [d.sales, row.sales],
                  [
                    d.sold,
                    row.observed
                      ? pct.format(row.fast / row.observed) +
                        ' (' +
                        row.fast +
                        '/' +
                        row.observed +
                        ')'
                      : '—',
                  ],
                  [d.stock, row.stock],
                  [d.pace, next ?? '—'],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </article>
          )
        })}
      </section>
      {owner && (
        <section>
          <h2>{d.market}</h2>
          <p>
            {d.period} · {date.format(new Date(s.from))} –{' '}
            {date.format(new Date(s.through))}{' '}
            {s.country && ' · ' + s.country + ' / ' + s.currency}
          </p>
          {s.sample ? (
            <>
              <p>{d.disclosure}</p>
              <table>
                <thead>
                  <tr>
                    <td />
                    <th scope="col">{d.mine}</th>
                    {s.shared && <th scope="col">{d.peers}</th>}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">{d.score}</th>
                    <td>{pct.format(s.sample.rate / 100)}</td>
                    {s.shared && (
                      <td>{s.peers ? pct.format(s.peers.rate / 100) : '—'}</td>
                    )}
                  </tr>
                  <tr>
                    <th scope="row">{d.median}</th>
                    <td>{money.format(s.sample.medianOre / 100)}</td>
                    {s.shared && (
                      <td>
                        {s.peers ? money.format(s.peers.medianOre / 100) : '—'}
                      </td>
                    )}
                  </tr>
                </tbody>
              </table>
              {!s.peers && <p>{d.waiting}</p>}
            </>
          ) : (
            <p>{d.insufficient}</p>
          )}
          {(s.shared || s.sample) && (
            <div className={styles.controls}>
              {!s.shared && (
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={consent}
                    disabled={!!busy}
                    onChange={(event) => agree(event.target.checked)}
                  />
                  {d.confirm}
                </label>
              )}
              <Button
                type="button"
                variant="secondary"
                onClick={() => void run('share')}
                disabled={!!busy || (!s.shared && !consent)}
              >
                {s.shared ? d.exit : d.join}
              </Button>
            </div>
          )}
          {error === 'share' && <p role="alert">{d.error}</p>}
        </section>
      )}
    </div>
  )
}
