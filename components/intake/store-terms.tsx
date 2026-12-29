import type { Dictionary } from '@/lib/i18n'
import type { StorePolicyBody } from '@/lib/engine/store-policy'

export function StoreTerms({
  policy,
  all,
  manage,
}: {
  policy: StorePolicyBody
  all: Dictionary
  manage: boolean
}) {
  const t = all.storePolicy
  return (
    <details className="store-terms">
      <summary>
        {t.baseTerms} · {policy.commissionRatePercent}% ·{' '}
        {t[policy.commissionBasis]}
      </summary>
      <p>
        {t.commissionRatePercent} {policy.commissionRatePercent} ·{' '}
        {t.salePeriodDays} {policy.salePeriodDays}
      </p>
      {manage && (
        <a
          className="text-link"
          href="/settings#policy-section-economy"
          target="_blank"
          rel="noopener noreferrer"
        >
          {t.title}
        </a>
      )}
    </details>
  )
}
