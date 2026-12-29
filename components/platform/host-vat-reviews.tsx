import type { VatReview } from '@/lib/engine/vat-reviews'
import type { Dictionary } from '@/lib/i18n'

export function HostVatReviews({
  reviews,
  d,
  locale,
}: {
  reviews: VatReview[] | null
  d: Dictionary['vat']
  locale: string
}) {
  if (!reviews) return <p role="status">{d.loadError}</p>
  if (!reviews.length) return null
  const failed = reviews.filter((r) => r.status === 'unverified')
  const unknown = reviews.filter((r) => r.status === 'unavailable')
  const pending = reviews.filter((r) => r.status === 'pending')
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  })
  const list = (items: VatReview[]) => (
    <ul className="vat-reviews">
      {items.map((r) => (
        <li key={r.eventId}>
          <div>
            <strong>{r.name}</strong> ({r.slug})
            <div>
              {d[r.status]} ·{' '}
              <time dateTime={new Date(r.created * 1000).toISOString()}>
                {date.format(r.created * 1000)} UTC
              </time>
            </div>
          </div>
          <a
            className="text-link"
            href={
              'https://dashboard.stripe.com/' +
              (r.live ? '' : 'test/') +
              'events/' +
              r.eventId
            }
            target="_blank"
            rel="noopener noreferrer"
          >
            {d.open} · {r.name}
          </a>
        </li>
      ))}
    </ul>
  )
  return (
    <section className="card intake-form" aria-labelledby="vat-reviews-title">
      <h2 id="vat-reviews-title">{d.title}</h2>
      {failed.length > 0 && (
        <>
          <p role="alert">
            <strong>
              {d.alert} ({failed.length})
            </strong>
          </p>
          <p>{d.action}</p>
          {list(failed)}
        </>
      )}
      {unknown.length > 0 && (
        <>
          <p>{d.retry}</p>
          {list(unknown)}
        </>
      )}
      {pending.length > 0 && (
        <details>
          <summary>
            {d.pending} ({pending.length})
          </summary>
          {list(pending)}
        </details>
      )}
    </section>
  )
}
