import { readPlanStatus } from '@/lib/engine/plans'
import { z } from 'zod'
import { StoreTerms } from '@/components/intake/store-terms'
import { readStorePolicy } from '@/lib/engine/store-policy'
import { similarEnabled } from '@/lib/engine/similar-items'
import { readStoreCurrency } from '@/lib/engine/money'
import { platformPageMetadata } from '@/lib/platform/page-metadata'
import { FormHelpHeading } from '@/components/help/form-help-heading'
import { NavigationLink as Link } from '@/components/platform/navigation-warning'
import { notFound } from 'next/navigation'
import { requirePlatform } from '@/lib/platform/context'
import { dictionary } from '@/lib/i18n'
import { readSellersOverview } from '@/lib/engine/sellers'
import { readPrinters } from '@/lib/engine/printing'
import { resolveReceptionAssistance } from '@/lib/assistance/reception-config'
import { readItemCategories } from '@/lib/engine/item-categories'
import { readAssortmentGroups } from '@/lib/engine/item-classification'
import { readAttributeVocabulary } from '@/lib/engine/attributes'
import type { AgreementSummary } from '@/components/intake/seller-agreement-fields'
import { QuickReception } from '@/components/intake/quick-reception'

/** Quick reception: seller, photo, facts, price, label; one screen per item. */
export default async function QuickIntake({
  searchParams,
}: {
  searchParams: Promise<{ seller?: string }>
}) {
  if (process.env.KOMISIO_INTAKE_ENABLED !== 'true') notFound()
  const ctx = await requirePlatform()
  const a = ctx.active
  if (!a || !['owner', 'admin', 'staff'].includes(a.role)) notFound()
  if ((await readPlanStatus(ctx.client, a.id))?.intakeBlocked) {
    const t = dictionary(ctx.locale)
    return (
      <section className="card intake-form">
        <h1>{t.quickIntake.title}</h1>
        <p>{t.plans.hosted.free}</p>
        <Link className="text-link" href="/intake/items">
          {t.nav.goods}
        </Link>
        {a.role === 'owner' && (
          <Link className="text-link" href="/settings?tab=store#subscription">
            {t.plans.hosted.title}
          </Link>
        )}
      </section>
    )
  }
  const sellerId = (await searchParams).seller
  if (sellerId !== undefined && !z.uuid().safeParse(sellerId).success)
    notFound()
  const selected = sellerId
    ? await ctx.client
        .from('sellers')
        .select('id,name,email,phone')
        .eq('tenant_id', a.id)
        .eq('id', sellerId)
        .maybeSingle()
    : null
  if (selected?.error) throw new Error('Unable to read seller')
  if (sellerId && !selected?.data) notFound()
  const all = dictionary(ctx.locale)
  const d = all.quickIntake
  const { policy } = await readStorePolicy(ctx.client, a.id)
  const profile = policy.intakeProfile ?? 'quick'
  const [sellers, printers, assistance, vocabulary, agreement, currency] =
    await Promise.all([
      readSellersOverview(ctx.client, a.id, '', 12),
      readPrinters(ctx.client, a.id),
      resolveReceptionAssistance(ctx.client, a.id),
      readAttributeVocabulary(ctx.client, a.id),
      ctx.client
        .from('seller_agreement_versions')
        .select(
          'id,title,version,language,translations:seller_agreement_translations(id,title,language)',
        )
        .eq('tenant_id', a.id)
        .order('version', { ascending: false })
        .limit(1)
        .maybeSingle(),
      readStoreCurrency(ctx.client, a.id),
    ])
  if (agreement.error) throw new Error('Unable to read current agreement')
  const [groups, categories] = await Promise.all([
    readAssortmentGroups(ctx.client, a.id),
    readItemCategories(ctx.client, a.id),
  ])
  return (
    <div className="intake quick-page">
      <div className="intake-header">
        <FormHelpHeading title={d.title} level={1} help={d.formHelp} />
        <Link className="text-link" href="/intake">
          {all.nav.receiveBag}
        </Link>
      </div>
      <p className="intake-method-hint">{all.intake.quickHint}</p>
      {profile === 'full' ? (
        <p className="intake-notice">
          {d.profileFull}{' '}
          <Link className="text-link" href="/settings?tab=policy">
            {d.openPolicy}
          </Link>
        </p>
      ) : (
        <QuickReception
          termsSummary={
            <StoreTerms
              policy={policy}
              all={all}
              manage={['owner', 'admin'].includes(a.role)}
            />
          }
          similar={similarEnabled(a.id)}
          currency={currency}
          scanFocusLabel={all.scanFocus}
          key={a.id + ':' + (sellerId ?? '')}
          initialSeller={
            selected?.data
              ? {
                  id: selected.data.id,
                  name: selected.data.name,
                  contact: selected.data.email || selected.data.phone,
                }
              : undefined
          }
          emptyDirectory={sellers?.total === 0}
          tenantId={a.id}
          sellersTotal={sellers?.total ?? 0}
          sellers={(sellers?.sellers ?? []).map((s) => ({
            id: s.id,
            name: s.name,
            contact: s.contact,
          }))}
          printers={printers
            .filter((p) => p.active)
            .map((p) => ({ id: p.id, name: p.name }))}
          vocabulary={vocabulary}
          typeSettings={all.vocabularySettings}
          canManageTypes={['owner', 'admin'].includes(a.role)}
          groups={groups}
          categories={categories}
          lang={ctx.locale}
          assistance={assistance !== null}
          d={d}
          sellerForms={{
            intake: all.intake,
            details: all.sellerDetails,
            agreements: all.agreements,
          }}
          agreement={agreement.data as AgreementSummary | null}
        />
      )}
    </div>
  )
}

export const generateMetadata = () =>
  platformPageMetadata((d) => d.quickIntake.title)
