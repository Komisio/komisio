import { intlLocale, type Dictionary } from '@/lib/i18n'
import { NavigationLink as Link } from './navigation-warning'
import { trialLabel, trialDeadline } from '@/lib/platform/trial-countdown'
import { hostedPrice } from '@/lib/platform/hosted-prices'
import type { PlanStatus } from '@/lib/engine/plans'

/** The store's plan on the settings page: state, dates and what they mean. */
export function PlanPanel({
  status,
  locale,
  d,
  actions,
}: {
  status: PlanStatus | null
  locale: string
  d: Dictionary['plans']
  actions?: React.ReactNode
}) {
  if (!status || !status.billing) return null
  const date = (iso: string | null | undefined) =>
    iso
      ? new Date(iso).toLocaleDateString(intlLocale(locale), {
          timeZone: 'Europe/Stockholm',
        })
      : null
  if (status.hosted && !['closed', 'read_only'].includes(status.state)) {
    const h = d.hosted
    const price = hostedPrice(status.country)
    const canJoin = status.state === 'trial' || status.state === 'free'
    const first = status.firstPaymentAt && !status.activeUntil
    return (
      <section
        id="subscription"
        className="card intake-form"
        aria-label={h.title}
      >
        <h2>{h.title}</h2>
        <p>
          <strong>
            {status.state === 'trial' && status.daysLeft != null
              ? trialLabel(h, status.daysLeft)
              : d.states[status.state]}
          </strong>
        </p>
        {status.state === 'trial' && (
          <p>
            {h.trial.replace(
              '{date}',
              status.trialEndsAt
                ? trialDeadline(status.trialEndsAt, intlLocale(locale))
                : '',
            )}
          </p>
        )}
        {canJoin &&
          (price ? (
            <p>{h.offer.replace('{price}', price)}</p>
          ) : (
            <p>
              <Link
                className="text-link"
                href="/settings?tab=profile#profile-country"
              >
                {h.country}
              </Link>
            </p>
          ))}
        {status.provider === 'stripe' && !canJoin && price && (
          <p>{h.rate.replace('{price}', price)}</p>
        )}
        {first && (
          <p>{h.booked.replace('{date}', date(status.firstPaymentAt) ?? '')}</p>
        )}
        {status.activeUntil && status.state === 'active' && (
          <p>
            {d.activeUntil} {date(status.activeUntil)}
          </p>
        )}
        {status.state === 'past_due' && (
          <p>{h.grace.replace('{date}', date(status.graceEndsAt) ?? '')}</p>
        )}
        {(canJoin || status.state === 'past_due' || status.activeUntil) && (
          <p>{h.free}</p>
        )}
        {actions}
      </section>
    )
  }
  const deadline =
    status.state === 'trial'
      ? [d.trialEndsAt, date(status.trialEndsAt)]
      : status.state === 'past_due'
        ? [d.graceEndsAt, date(status.graceEndsAt)]
        : status.state === 'active' && status.activeUntil
          ? [d.activeUntil, date(status.activeUntil)]
          : null
  return (
    <section className="card intake-form" aria-label={d.heading}>
      <h2>{d.heading}</h2>
      <p>
        <strong>{d.states[status.state]}</strong>
        {deadline?.[1] ? ` · ${deadline[0]} ${deadline[1]}` : ''}
      </p>
      <p>{d.explain[status.state]}</p>
      {actions}
      <p>
        <small>{d.priceNote}</small>
      </p>
    </section>
  )
}
