import { NavigationLink as Link } from './navigation-warning'
import { intlLocale, type Dictionary } from '@/lib/i18n'
import { hostedPrice } from '@/lib/platform/hosted-prices'
import {
  trialDeadline,
  trialLabel,
  trialStage,
} from '@/lib/platform/trial-countdown'
import { TrialRefresh } from './trial-refresh'
import styles from './plan-banner.module.css'
import type { PlanStatus } from '@/lib/engine/plans'

/** Only owners see a hosted trial offer. Staff see intake restrictions at expiry. */
export function PlanBanner({
  status,
  isOwner,
  locale = 'sv',
  d,
}: {
  status: PlanStatus | null
  isOwner: boolean
  locale?: string
  d: Dictionary['plans']
}) {
  if (!status || !status.billing) return null
  if (status.hosted && ['trial', 'past_due', 'free'].includes(status.state)) {
    const h = d.hosted
    const grace = status.state === 'past_due'
    const deadline = grace ? status.graceEndsAt : status.trialEndsAt
    const date = deadline
      ? new Date(deadline).toLocaleDateString(intlLocale(locale), {
          timeZone: 'Europe/Stockholm',
        })
      : ''
    if (!isOwner && !status.intakeBlocked) return null
    if (
      status.state === 'trial' &&
      status.daysLeft != null &&
      deadline &&
      !status.intakeBlocked
    ) {
      const days = status.daysLeft
      const stage = trialStage(days)
      const price = hostedPrice(status.country)
      const showOffer = stage !== 'early'
      const needsCountry = showOffer && !price
      return (
        <div className={styles.banner} data-stage={stage} role="status">
          {status.trialRefreshAt && <TrialRefresh at={status.trialRefreshAt} />}
          <div className={styles.copy}>
            <strong>{trialLabel(h, days)}</strong>
            <time dateTime={deadline}>
              {h.ends.replace(
                '{date}',
                showOffer ? trialDeadline(deadline, intlLocale(locale)) : date,
              )}
            </time>
            {showOffer && price && (
              <span>{h.optionalRate.replace('{price}', price)}</span>
            )}
          </div>
          <Link
            className={stage === 'final' ? 'btn btn-primary' : 'text-link'}
            href={
              needsCountry
                ? '/settings?tab=profile#profile-country'
                : '/settings?tab=store#subscription'
            }
          >
            {needsCountry
              ? h.setCountry
              : stage === 'final'
                ? h.choose
                : h.terms}
          </Link>
        </div>
      )
    }
    return (
      <p className="intake-notice" role="status">
        {status.intakeBlocked
          ? h.free
          : (grace ? h.grace : h.trial).replace('{date}', date)}{' '}
        {isOwner ? (
          <Link className="text-link" href="/settings?tab=store#subscription">
            {h.title}
          </Link>
        ) : null}
      </p>
    )
  }
  const fill = (t: string) => t.replace('{days}', String(status.daysLeft ?? 0))
  let text: string | null = null
  let alert = false
  if (status.state === 'trial' && (status.daysLeft ?? 99) <= 7)
    text = fill(d.trialEndingSoon)
  else if (status.state === 'past_due') {
    text = fill(d.pastDue)
    alert = true
  } else if (status.state === 'read_only') {
    text = d.readOnly
    alert = true
  } else if (status.state === 'closed') {
    text = d.closed
    alert = true
  }
  if (!text) return null
  return (
    <p className="intake-notice" role={alert ? 'alert' : 'status'}>
      {text}
      {isOwner && status.state !== 'closed'
        ? ` ${d.contactToActivate}`
        : ''}{' '}
      <Link className="text-link" href="/settings?tab=store">
        {d.details}
      </Link>
    </p>
  )
}
