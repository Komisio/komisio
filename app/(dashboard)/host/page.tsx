import './host.css'
import { platformPageMetadata } from '@/lib/platform/page-metadata'
import { notFound } from 'next/navigation'
import Link from '@/components/platform/working-link'
import { requirePlatform } from '@/lib/platform/context'
import { readVatReviews } from '@/lib/engine/vat-reviews'
import { HostVatReviews } from '@/components/platform/host-vat-reviews'
import { HostScanUsage } from '@/components/platform/host-scan-usage'
import { readScanUsage } from '@/lib/engine/scan-usage'
import { dictionary, intlLocale } from '@/lib/i18n'
import {
  isPlatformHost,
  readHostActivity,
  readHostOverview,
  readPlanStatus,
} from '@/lib/engine/plans'
import { HostPlans } from '@/components/platform/host-plans'
import { HostAi } from '@/components/platform/host-ai'
import { readAiPlatformSettings } from '@/lib/engine/ai-credits'
import { readCentralAppIntake } from '@/lib/engine/central-app-intake'
import { HostCentralApp } from '@/components/platform/host-central-app'
import { accountDeletionCopy } from '@/lib/platform/account-deletion-copy'

/** Platform host overview: every store's plan state and manual activation. */
export default async function Host() {
  const ctx = await requirePlatform(false)
  if (!(await isPlatformHost(ctx.client))) notFound()
  const d = dictionary(ctx.locale)
  const [rows, activity, ai, plan, central, scan, vat] = await Promise.all([
    readHostOverview(ctx.client),
    readHostActivity(ctx.client),
    readAiPlatformSettings(ctx.client),
    ctx.active
      ? readPlanStatus(ctx.client, ctx.active.id)
      : Promise.resolve(null),
    readCentralAppIntake(ctx.client),
    ctx.support ? null : readScanUsage(ctx.client),
    ctx.support ? null : readVatReviews(ctx.client),
  ])
  return (
    <div className="host-console">
      <div className="page-heading">
        <div className="eyebrow">{d.platform}</div>
        <h1>{d.plans.hostTitle}</h1>
        <p>{d.plans.hostIntro}</p>
      </div>
      {!ctx.support && (
        <HostVatReviews
          reviews={vat}
          d={d.vat}
          locale={intlLocale(ctx.locale)}
        />
      )}
      <HostPlans
        rows={rows}
        billingEnabled={plan?.billing === true}
        activity={Object.fromEntries(activity)}
        locale={ctx.locale}
        d={d.plans}
        supportLabels={d.hostSupport}
        supportActive={!!ctx.support}
      />
      {!ctx.support && <HostAi settings={ai} d={d.credits.host} />}
      {!ctx.support && (
        <HostScanUsage
          rows={scan}
          d={d.scanUsage}
          locale={intlLocale(ctx.locale)}
        />
      )}
      {!ctx.support && !central.submissionsClosed && (
        <HostCentralApp
          initial={central}
          stores={ctx.tenants.filter(
            (t) => t.role === 'owner' || t.role === 'admin',
          )}
          d={d.centralApp}
        />
      )}
      <div className="host-privacy">
        {!ctx.support && (
          <Link className="text-link" href="/host/account-deletion">
            {accountDeletionCopy(ctx.locale).title}
          </Link>
        )}
        <Link
          className="text-link"
          href="/intake/integrations/privacy?unmatched=1"
        >
          {d.shopifyPrivacy.unmatched}
        </Link>
      </div>
    </div>
  )
}

export const generateMetadata = () =>
  platformPageMetadata((d) => d.plans.hostTitle)
