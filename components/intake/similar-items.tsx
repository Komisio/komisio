'use client'
import { useEffect, useRef, useState } from 'react'
import { guidePriceInput, quickPriceOre } from '@/lib/intake/quick-price'
import { Button } from '@/components/ui/button'
import { intlLocale, type Dictionary } from '@/lib/i18n'
import type { SimilarResult } from '@/lib/engine/similar-items'
import type { PriceGuide } from '@/lib/assistance/price-guide'
import styles from './similar-items.module.css'

type Copy = Dictionary['quickIntake']['similar']
export function SimilarItems({
  tenant,
  initial,
  currency,
  price,
  locked,
  onApply,
  d,
  lang,
}: {
  tenant: string
  initial: string
  currency: string
  price: string
  locked: boolean
  onApply: (value: string) => void
  d: Copy
  lang: string
}) {
  const [query, edit] = useState(initial)
  const [result, show] = useState<
    (SimilarResult & { guide?: PriceGuide }) | 'error' | 'busy' | null
  >(null)
  const current = useRef<AbortController | null>(null)
  function cancel() {
    current.current?.abort()
    current.current = null
  }
  useEffect(() => () => cancel(), [])
  const valid =
    query.trim().length >= 2 &&
    !/(@|https?:\/\/|www\.|(?:\d[ .()+-]*){7})/iu.test(query)
  async function search(mode: 'hybrid' | 'text' | 'guide') {
    if (!valid || current.current) return
    const c = new AbortController()
    current.current = c
    show('busy')
    const timer = setTimeout(() => c.abort(), mode === 'guide' ? 16000 : 9000)
    try {
      const response = await fetch('/api/reception/similar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: c.signal,
        body: JSON.stringify({ tenantId: tenant, query: query.trim(), mode }),
      })
      if (!response.ok) throw Error()
      const value: SimilarResult = await response.json()
      if (current.current === c) show(value)
    } catch {
      if (current.current === c) show('error')
    } finally {
      clearTimeout(timer)
      if (current.current === c) current.current = null
    }
  }
  const guide = result && typeof result === 'object' ? result.guide : undefined
  const candidate =
    guide && 'ore' in guide && result && typeof result === 'object'
      ? guidePriceInput(guide.ore, result.currency, currency)
      : null
  const date = new Intl.DateTimeFormat(intlLocale(lang), {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  const money =
    result && typeof result === 'object'
      ? new Intl.NumberFormat(intlLocale(lang), {
          style: 'currency',
          currency: result.currency,
        })
      : null
  return (
    <details
      className={styles.panel}
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          cancel()
          show(null)
        }
      }}
    >
      <summary>
        {d.title} · {d.guide}
      </summary>
      <div className={styles.tools}>
        <label>
          {d.query}
          <input
            type="search"
            maxLength={512}
            value={query}
            onChange={(e) => {
              cancel()
              edit(e.target.value)
              show(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void search('text')
              }
            }}
          />
        </label>
        <Button
          type="button"
          disabled={!valid || result === 'busy'}
          variant="secondary"
          onClick={() => void search('hybrid')}
        >
          {d.search}
        </Button>
        <Button
          type="button"
          disabled={!valid || result === 'busy'}
          variant="ghost"
          onClick={() => void search('text')}
        >
          {d.text}
        </Button>
        <Button
          type="button"
          disabled={!valid || result === 'busy'}
          onClick={() => void search('guide')}
        >
          {d.guide}
        </Button>
      </div>
      <p>
        {d.hint} {d.period} {d.priceNote}
      </p>
      <div role="status">
        {result === 'busy' ? (
          d.busy
        ) : result === 'error' ? (
          d.error
        ) : result ? (
          <>
            {d[result.mode]} · {result.matches.length || d.empty}
          </>
        ) : null}
      </div>
      {guide && (
        <div className={styles.guide} role="status">
          {'ore' in guide ? (
            <>
              <span>{guide.basis === 'selected' ? d.selected : d.typical}</span>
              <strong>{money?.format(guide.ore / 100)}</strong>
              <span>
                {d.evidence} ({guide.sources.length}) ·{' '}
                {money?.format(guide.low / 100)} –{' '}
                {money?.format(guide.high / 100)}
              </span>
              {candidate &&
                (quickPriceOre(price) === guide.ore ? (
                  <span>{d.inField}</span>
                ) : (
                  <Button
                    className={styles.apply}
                    variant="secondary"
                    type="button"
                    disabled={locked}
                    onClick={() => onApply(candidate)}
                  >
                    {price.trim() ? d.replacePrice : d.usePrice}{' '}
                    {money?.format(guide.ore / 100)}
                  </Button>
                ))}
            </>
          ) : guide.basis === 'abstain' ? (
            d.abstain
          ) : (
            d.insufficientSales
          )}
        </div>
      )}
      {result && typeof result === 'object' && (
        <ul>
          {result.matches.map((row) => (
            <li key={row.id}>
              <div>
                <a
                  target="_blank"
                  rel="noopener noreferrer"
                  title={d.view}
                  href={'/intake/items/' + row.id}
                >
                  {row.title}
                </a>
                <p>
                  {d[row.state]}{' '}
                  {row.soldDate && (
                    <time dateTime={row.soldDate}>
                      {date.format(new Date(row.soldDate))}
                    </time>
                  )}{' '}
                  · {d.days} {row.days}
                  {guide &&
                    'sources' in guide &&
                    guide.sources.includes(row.id) && <b> · {d.evidence}</b>}
                </p>
              </div>
              <div className={styles.prices}>
                {row.soldOre !== null && (
                  <strong>
                    {d.final} {money?.format(row.soldOre / 100)}
                  </strong>
                )}
                {row.acceptedOre !== null && (
                  <span>
                    {d.accepted} {money?.format(row.acceptedOre / 100)}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </details>
  )
}
