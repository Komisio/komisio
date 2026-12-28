import { notFound } from 'next/navigation'
import Link from '@/components/platform/working-link'
import { requirePlatform } from '@/lib/platform/context'
import { dictionary } from '@/lib/i18n'
import { clipConfig } from '@/lib/assistance/visual-search'
import { similarEnabled } from '@/lib/engine/similar-items'
import { readInsights } from '@/lib/engine/store-insights'
import { StoreInsightsView } from '@/components/intake/store-insights'
import { platformPageMetadata } from '@/lib/platform/page-metadata'

export default async function Insights() {
  if (process.env.KOMISIO_INTAKE_ENABLED !== 'true') notFound()
  const ctx = await requirePlatform()
  const active = ctx.active
  if (
    !active ||
    ctx.support ||
    !['owner', 'admin', 'staff'].includes(active.role) ||
    !similarEnabled(active.id)
  )
    notFound()
  const all = dictionary(ctx.locale)
  const snapshot = await readInsights(ctx.client, active.id)
  return (
    <>
      <div className="page-heading workspace-heading">
        <h1>{all.insights.title}</h1>
        <Link className="text-link" href="/intake/stock">
          ← {all.stock.title}
        </Link>
      </div>
      {snapshot ? (
        <StoreInsightsView
          key={active.id}
          tenant={active.id}
          snapshot={snapshot}
          canIndex={active.role !== 'staff'}
          owner={active.role === 'owner'}
          configured={!!clipConfig()}
          lang={ctx.locale}
          d={all.insights}
          unknown={all.stock.uncategorised}
        />
      ) : (
        <p role="status">{all.insights.error}</p>
      )}
    </>
  )
}

export const generateMetadata = () =>
  platformPageMetadata((d) => d.insights.title)
