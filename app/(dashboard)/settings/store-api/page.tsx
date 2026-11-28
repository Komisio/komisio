import Link from 'next/link'
import { StoreApiKeys } from '@/components/platform/store-api-keys'
import { listInventoryKeys } from '@/lib/engine/store-inventory-api'
import { dictionary, intlLocale } from '@/lib/i18n'
import { can } from '@/lib/platform/permissions'
import { requirePlatform } from '@/lib/platform/context'

export default async function StoreApiSettings() {
  const ctx = await requirePlatform()
  const tenant = ctx.active!
  const dict = dictionary(ctx.locale)
  const d = dict.storeApi
  return (
    <section className="stack">
      <header className="page-heading">
        <h1>{d.title}</h1>
        <p>{d.intro}</p>
        <Link href="/developers/api">{d.reference}</Link>
      </header>
      {can(tenant.role, 'storeApi.manage') && (
        <StoreApiKeys
          key={tenant.id}
          tenantId={tenant.id}
          locale={intlLocale(ctx.locale)}
          d={d}
          resourceLabels={{
            items: dict.items.title,
            sellers: dict.nav.sellers,
            sales: dict.economy.sales,
            returns: dict.economy.returns,
            payouts: dict.payouts.title,
          }}
          keys={await listInventoryKeys(ctx.client, tenant.id)}
        />
      )}
    </section>
  )
}
