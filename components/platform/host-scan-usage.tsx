'use client'
import { useState } from 'react'
import type { ScanDay } from '@/lib/engine/scan-usage'
import type { Dictionary } from '@/lib/i18n'

const filters = ['purpose', 'account', 'model', 'day'] as const
const metrics = [
  'calls',
  'completed',
  'images',
  'input',
  'cached',
  'output',
  'list',
  'saved',
] as const

export function HostScanUsage({
  rows,
  d,
  locale,
}: {
  rows: ScanDay[] | null
  d: Dictionary['scanUsage']
  locale: string
}) {
  const [filter, setFilter] = useState({
    purpose: '',
    account: '',
    model: '',
    day: '',
  })
  const visible = (rows ?? []).filter((row) =>
    filters.every((key) => !filter[key] || row[key] === filter[key]),
  )
  const totals = {
    calls: 0,
    completed: 0,
    images: 0,
    input: 0,
    cached: 0,
    output: 0,
    list: 0,
    saved: 0,
    unknown: 0,
  }
  for (const row of visible)
    for (const k of [...metrics, 'unknown'] as const) totals[k] += row[k]
  const net = totals.list - totals.saved
  const money = (nano: number) =>
    ((nano * 9.78) / 1e9).toLocaleString(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    }) + ' SEK'
  const field = (key: (typeof metrics)[number], row: typeof totals) => {
    if ((key === 'cached' || key === 'saved') && row.unknown === row.calls)
      return '—'
    return key === 'list' || key === 'saved'
      ? money(row[key])
      : row[key].toLocaleString(locale)
  }
  return (
    <section className="card scan-report" aria-label={d.title}>
      <h2>{d.title}</h2>
      <p className="host-results">{d.note}</p>
      {!rows ? (
        <p role="status">{d.error}</p>
      ) : !rows.length ? (
        <p>{d.empty}</p>
      ) : (
        <>
          <div className="report-filters">
            {filters.map((key) => (
              <div key={key} className="field">
                <label htmlFor={'scan-filter-' + key}>{d[key]}</label>
                <select
                  id={'scan-filter-' + key}
                  value={filter[key]}
                  onChange={(e) =>
                    setFilter({ ...filter, [key]: e.target.value })
                  }
                >
                  <option value="">{d.all}</option>
                  {[...new Set(rows.map((r) => r[key]))].map((value) => (
                    <option key={value} value={value}>
                      {key === 'purpose'
                        ? d[value as ScanDay['purpose']]
                        : value}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          {!visible.length ? (
            <p>{d.empty}</p>
          ) : (
            <>
              <dl className="report-metrics" aria-live="polite">
                <div>
                  <dt>{d.cost}</dt>
                  <dd>{money(net)}</dd>
                </div>
                <div>
                  <dt>{d.thousand}</dt>
                  <dd>
                    {totals.completed
                      ? money((net * 1000) / totals.completed)
                      : '—'}
                  </dd>
                </div>
                {metrics.map((key) => (
                  <div key={key}>
                    <dt>
                      {d[key]}
                      {['input', 'cached', 'output'].includes(key)
                        ? ' (tokens)'
                        : ''}
                    </dt>
                    <dd>{field(key, totals)}</dd>
                  </div>
                ))}
              </dl>
              {totals.unknown > 0 && (
                <p className="host-results">
                  {d.unknown} ({totals.unknown})
                </p>
              )}
              <details className="host-setting-group">
                <summary>
                  {d.details} ({visible.length})
                </summary>
                <div
                  className="host-table-scroll"
                  tabIndex={0}
                  role="region"
                  aria-label={d.details}
                >
                  <table className="host-store-table">
                    <thead>
                      <tr>
                        {[
                          'day',
                          'purpose',
                          'account',
                          'model',
                          'cost',
                          ...metrics,
                        ].map((k) => (
                          <th key={k} scope="col">
                            {d[k as keyof typeof d]}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((row) => (
                        <tr key={filters.map((k) => row[k]).join(':')}>
                          <th scope="row">{row.day}</th>
                          <td>{d[row.purpose]}</td>
                          <td>{row.account}</td>
                          <td>{row.model}</td>
                          <td>{money(row.list - row.saved)}</td>
                          {metrics.map((k) => (
                            <td key={k}>{field(k, row)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </>
          )}
        </>
      )}
    </section>
  )
}
