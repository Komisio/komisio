import { NavigationLink as Link } from './navigation-warning'
import { intlLocale, type Dictionary } from '@/lib/i18n'
import type { PlanStatus } from '@/lib/engine/plans'

/** One line about the store's plan when it needs attention; nothing when all is well. */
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
    return (
      <p className="intake-notice" role="status">
        {status.intakeBlocked
          ? h.paused
          : (grace ? h.grace : h.trial).replace('{date}', date)}{' '}
        {isOwner ? (
          <Link className="text-link" href="/settings?tab=store#subscription">
            {h.title}
          </Link>
        ) : (
          h.free
        )}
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
