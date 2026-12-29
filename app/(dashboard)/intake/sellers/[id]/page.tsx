import { readStorePolicy } from '@/lib/engine/store-policy'
import { BackLink } from '@/components/platform/back-link'
import { statementTitle } from '@/lib/engine/self-billing'
import { SellerBusinessSummary } from '@/components/intake/seller-business-summary'
import { readStaffMailStatus } from '@/lib/engine/store-mail'
import { StoreMailStatus } from '@/components/seller/store-mail-status'
import { readSellerBank } from '@/lib/engine/seller-bank'
import { SellerBankAccount } from '@/components/seller/bank-details'
import { SellerItemsTable } from '@/components/intake/seller-items-table'
import { SellerAgreementPdf } from '@/components/intake/agreement-pdf-link'
import { readConsignmentFees } from '@/lib/engine/consignment-fees'
import { ConsignmentFeeHistory } from '@/components/intake/consignment-fee-history'
import { EventTime } from '@/components/ui/event-time'
import { SellerWelcome } from '@/components/intake/seller-welcome'
import { readSellerWelcome } from '@/lib/engine/communications'
import { platformPageMetadata } from '@/lib/platform/page-metadata'
import { statementPeriodDefaults } from '@/lib/intake/statement-period'
import { SellerTabs } from '@/components/intake/seller-tabs'
import { readBagQueue } from '@/lib/engine/bag-queue'
import { readSellerWorkspaceItems } from '@/lib/engine/seller-workspace'
import { EvidenceRecorder } from '@/components/intake/agreement-forms'
import { SellerProfileForm } from '@/components/intake/seller-profile-form'
import {
  initialSellerProfile,
  sellerProfileBody,
} from '@/lib/engine/seller-profile'
import { resolveSellerEmailLocale } from '@/lib/communications/locale'
import { NavigationLink as Link } from '@/components/platform/navigation-warning'
import HistoryLink from '@/components/platform/working-link'
import { SellerEconomyTabs } from '@/components/intake/seller-economy-tabs'
import { economyFormat } from '@/lib/intake/economy-format'
import './economy.css'
import { notFound } from 'next/navigation'
import { z } from 'zod'
import { requirePlatform } from '@/lib/platform/context'
import { dictionary, intlLocale, localeNames, isLocale } from '@/lib/i18n'
import { readStoreCurrency } from '@/lib/engine/money'
import {
  readEffectiveSellerTerms,
  readSellerTermsHistory,
} from '@/lib/engine/seller-terms'
import { SellerTermsForm } from '@/components/intake/seller-terms-form'
import { LedgerAdjustForm } from '@/components/intake/ledger-adjust-form'
import { SellerLedgerTable } from '@/components/intake/seller-ledger-table'
import {
  PayoutRequestForm,
  PayoutDecision,
} from '@/components/intake/payout-forms'
import { StatementForm } from '@/components/intake/statement-form'
import { readSellerStatements } from '@/lib/engine/statements'
import { readSellerCommunicationHistory } from '@/lib/engine/communications'
import { readPayouts } from '@/lib/engine/payouts'
import { readItems } from '@/lib/engine/items'
import { CommunicationForm } from '@/components/intake/communication-form'
import { PrintJobButton } from '@/components/intake/print-job-button'
import { readPrinters } from '@/lib/engine/printing'
import {
  readSellerBalance,
  readSellerLedger,
  readSellerLedgerHistory,
  formatSignedOre,
} from '@/lib/engine/seller-ledger'

export default async function Seller({
  params,
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
  params: Promise<{ id: string }>
}) {
  if (process.env.KOMISIO_INTAKE_ENABLED !== 'true') notFound()
  const id = z.uuid().safeParse((await params).id)
  if (!id.success) notFound()
  const query = await searchParams
  const feePageValue = z.coerce
    .number()
    .int()
    .min(0)
    .max(1000000)
    .safeParse(query.feePage ?? 0)
  if (!feePageValue.success) notFound()
  const ledgerPageValue = z.coerce
    .number()
    .int()
    .min(0)
    .max(1000000)
    .safeParse(query.ledgerPage ?? 0)
  if (!ledgerPageValue.success) notFound()
  const messagePageValue = z.coerce
    .number()
    .int()
    .min(0)
    .max(1000000)
    .safeParse(query.messagesPage ?? 0)
  if (!messagePageValue.success) notFound()
  const ctx = await requirePlatform(),
    tenant = ctx.active!,
    currency = await readStoreCurrency(ctx.client, tenant.id),
    all = dictionary(ctx.locale),
    d = all.sellerTerms
  const seller = await ctx.client
    .from('sellers')
    .select(
      'id,name,email,phone,seller_type,created_at,profile,profile_revision,privacy_closed_at',
    )
    .eq('tenant_id', tenant.id)
    .eq('id', id.data)
    .maybeSingle()
  if (seller.error) throw new Error('Unable to read seller')
  if (!seller.data) notFound()
  if (seller.data.privacy_closed_at) {
    const privacy = all.sellerPrivacy
    return (
      <div className="grid max-w-3xl gap-5">
        <BackLink className="text-link" href="/intake/sellers">
          {all.returnNavigation.back}
        </BackLink>
        <h1>{privacy.closedName}</h1>
        <p>{privacy.closed}</p>
        <p>{privacy.remaining}</p>
        {['owner', 'admin'].includes(tenant.role) && (
          <>
            <Link
              className="text-link"
              href={`/intake/sellers/${id.data}/privacy`}
            >
              {privacy.title}
            </Link>
            <a className="text-link" href={`/api/sellers/${id.data}/export`}>
              {all.intake.exportSellerData}
            </a>
          </>
        )}
      </div>
    )
  }
  const mailStatus = ['owner', 'admin', 'staff'].includes(tenant.role)
    ? await readStaffMailStatus(ctx.client, tenant.id, id.data)
    : null
  const canReadBank = ['owner', 'admin'].includes(tenant.role)
  const bank = canReadBank
    ? await readSellerBank(ctx.client, tenant.id, id.data)
    : null
  const fees = await readConsignmentFees(
    ctx.client,
    tenant.id,
    id.data,
    feePageValue.data * 25,
  )
  const welcomeStatus = await readSellerWelcome(ctx.client, tenant.id, id.data)
  const [
    terms,
    history,
    balance,
    ledger,
    statements,
    communicationHistory,
    payouts,
    items,
  ] = await Promise.all([
    readEffectiveSellerTerms(ctx.client, tenant.id, id.data),
    readSellerTermsHistory(ctx.client, tenant.id, id.data),
    readSellerBalance(ctx.client, tenant.id, id.data),
    readSellerLedgerHistory(
      ctx.client,
      tenant.id,
      id.data,
      ledgerPageValue.data,
    ),
    readSellerStatements(ctx.client, tenant.id, id.data),
    readSellerCommunicationHistory(
      ctx.client,
      tenant.id,
      id.data,
      messagePageValue.data,
    ),
    readPayouts(ctx.client, tenant.id, id.data),
    readItems(ctx.client, tenant.id, id.data),
  ])
  const w = all.sellerWorkspace
  const communications = communicationHistory.items
  // The overview remains newest-first even while the economy tab shows older history.
  const recentLedger =
    ledger.page === 0
      ? ledger.items
      : await readSellerLedger(ctx.client, tenant.id, id.data)
  const pageValue = z.coerce
    .number()
    .int()
    .min(0)
    .max(1000000)
    .safeParse(query.itemsPage ?? 0)
  if (!pageValue.success) notFound()
  const itemsPage = pageValue.data
  const sellerPath = '/intake/sellers/' + id.data
  function messagePageHref(page: number) {
    const next = new URLSearchParams()
    for (const key of ['ledgerPage', 'itemsPage', 'older', 'newer'])
      if (typeof query[key] === 'string') next.set(key, query[key])
    next.set('messagesPage', String(page))
    return `${sellerPath}?${next}#seller-communication`
  }
  const [dropoffs, dropoffCount, workspaceItems, agreement] = await Promise.all(
    [
      readBagQueue(ctx.client, tenant.id, {
        seller: id.data,
        older: query.older,
        newer: query.newer,
      }),
      ctx.client
        .from('bag_receipts')
        .select('id', { head: true, count: 'exact' })
        .eq('tenant_id', tenant.id)
        .eq('seller_id', id.data),
      readSellerWorkspaceItems(ctx.client, tenant.id, id.data, itemsPage),
      ctx.client
        .from('seller_agreement_versions')
        .select(
          'id,title,body,version,language,translations:seller_agreement_translations(id,title,language)',
        )
        .eq('tenant_id', tenant.id)
        .order('version', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ],
  )
  if (dropoffCount.error || agreement.error)
    throw new Error('Unable to read seller workspace')
  const evidence = agreement.data
    ? await ctx.client
        .from('seller_agreement_evidence')
        .select('id,reference,recorded_at,source,translation_id')
        .eq('tenant_id', tenant.id)
        .eq('seller_id', id.data)
        .eq('agreement_id', agreement.data.id)
        .order('recorded_at', { ascending: false })
        .limit(20)
    : { data: [], error: null }
  if (evidence.error)
    throw new Error('Unable to read seller agreement evidence')
  const c = all.communications
  const printers = await readPrinters(ctx.client, tenant.id)
  const sellerItems = items.filter((i) => i.seller_id === id.data)
  // The reference list contains at most 50 items. Reuse the current 25-item
  // projection and read only its missing first/second page, never one RPC per item.
  const [referencePages, soldLines] = await Promise.all([
    tenant.role !== 'readonly' && workspaceItems
      ? Promise.all(
          Array.from(
            { length: Math.ceil(sellerItems.length / 25) },
            (_, page) =>
              workspaceItems.page === page
                ? workspaceItems
                : readSellerWorkspaceItems(
                    ctx.client,
                    tenant.id,
                    id.data,
                    page,
                  ),
          ),
        )
      : [],
    sellerItems.length
      ? ctx.client
          .from('sale_lines')
          .select('id,item_id,seller_credit_ore')
          .eq('tenant_id', tenant.id)
          .in(
            'item_id',
            sellerItems.map((i) => i.id),
          )
          .limit(50)
      : { data: [], error: null },
  ])
  const referenceTitles = new Map(
    referencePages.flatMap(
      (page) => page?.items.map((item) => [item.id, item.title] as const) ?? [],
    ),
  )
  const itemReferenceLabel = (itemId: string) => {
    const reference = 'I-' + itemId.slice(0, 8).toUpperCase()
    const title = referenceTitles.get(itemId)?.trim()
    return title ? `${title} · ${reference}` : reference
  }
  if (soldLines.error) throw new Error('Unable to read seller sale references')
  const references = {
    item_accepted: sellerItems.map((i) => ({
      id: i.id,
      label: itemReferenceLabel(i.id),
    })),
    item_sold: (soldLines.data ?? []).map((l) => ({
      id: String(l.id),
      label: `${itemReferenceLabel(String(l.item_id))} · ${all.sales.sellerCredit}: ${formatSignedOre(Number(l.seller_credit_ore))} ${currency}`,
    })),
    payout_approved: payouts
      .filter((p) => p.status === 'approved')
      .map((p) => ({
        id: p.id,
        label: `${formatSignedOre(p.amount_ore)} ${currency}`,
      })),
    payout_paid: payouts
      .filter((p) => p.status === 'paid')
      .map((p) => ({
        id: p.id,
        label: `${formatSignedOre(p.amount_ore)} ${currency} · ${p.payment_reference}`,
      })),
    statement_issued: statements.map((s) => ({
      id: s.id,
      label: `${statementTitle(s, all.statements)} ${s.number}`,
    })),
  }
  const l = all.ledger,
    st = all.statements
  const statementPeriod = statementPeriodDefaults()
  const profile = seller.data.profile
    ? sellerProfileBody.parse(seller.data.profile)
    : initialSellerProfile(seller.data)
  const storeLanguage = await resolveSellerEmailLocale(ctx.client, tenant.id)
  const profileHistory = await ctx.client
    .from('seller_profile_versions')
    .select('id,revision,profile,created_at')
    .eq('tenant_id', tenant.id)
    .eq('seller_id', id.data)
    .order('revision', { ascending: false })
    .limit(20)
  if (profileHistory.error)
    throw new Error('Unable to read seller profile history')
  const write = tenant.role !== 'readonly'
  const quick =
    write &&
    (await readStorePolicy(ctx.client, tenant.id)).policy.intakeProfile !==
      'full'
  const money = (ore: number) => economyFormat(ctx.locale).money(ore, currency)
  const when = (iso: string) =>
    new Date(iso).toLocaleDateString(intlLocale(ctx.locale), {
      timeZone: 'Europe/Stockholm',
    })
  return (
    <div className="seller-profile">
      <BackLink className="text-link" href="/intake/sellers">
        {all.returnNavigation.back}
      </BackLink>
      <div className="page-heading">
        <h1>{seller.data.name}</h1>
        <p>{w.intro}</p>
        <div className="seller-contact">
          {seller.data.email && (
            <a href={`mailto:${seller.data.email}`}>{seller.data.email}</a>
          )}
          {seller.data.phone && (
            <a href={`tel:${seller.data.phone}`}>{seller.data.phone}</a>
          )}
        </div>
      </div>
      {write && (
        <div className="seller-workspace-actions">
          {quick && (
            <Link
              className="btn btn-primary"
              href={'/intake/quick?seller=' + id.data}
            >
              {all.dashboard.priceNow}
            </Link>
          )}
          <Link
            className={quick ? 'btn btn-secondary' : 'btn btn-primary'}
            href={'/intake?seller=' + id.data + '#new-seller'}
          >
            {all.intake.receive}
          </Link>
        </div>
      )}
      <SellerTabs
        d={w}
        panels={{
          overview: (
            <>
              <div className="seller-summary-grid">
                <section className="card">
                  <h2>{all.sellerProfile.balance}</h2>
                  <strong>
                    {formatSignedOre(balance.availableOre)} {currency}
                  </strong>
                  <span>{l.available}</span>
                  <small>
                    {l.reserved}: {formatSignedOre(balance.reservedOre)}{' '}
                    {currency}
                  </small>
                  <a href="#seller-economy">{w.economy} →</a>
                </section>
                <section className="card">
                  <h2>{w.items}</h2>
                  <strong>{workspaceItems?.total ?? '—'}</strong>
                  <a href="#seller-items">{w.items} →</a>
                </section>
                <section className="card">
                  <h2>{w.dropoffs}</h2>
                  <strong>{dropoffCount.count ?? '—'}</strong>
                  <a href="#seller-dropoffs">{w.dropoffs} →</a>
                </section>
              </div>
              <section className="card intake-form">
                <h2>{w.recent}</h2>
                {recentLedger.length ? (
                  <ul className="seller-workspace-list">
                    {recentLedger.slice(0, 5).map((e) => (
                      <li key={e.id}>
                        <div>
                          <strong>{l.kinds[e.kind]}</strong>
                          <small>
                            <EventTime
                              value={e.occurred_at}
                              locale={ctx.locale}
                            />
                          </small>
                        </div>
                        <span>
                          {formatSignedOre(e.amount_ore)} {currency}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{l.empty}</p>
                )}
                <a className="text-link" href="#seller-economy">
                  {all.sellerProfile.transactions} →
                </a>
              </section>
              {profile.notes && (
                <section className="card intake-form seller-note-preview">
                  <h2>{all.sellerDetails.notes}</h2>
                  <p>{profile.notes}</p>
                </section>
              )}
            </>
          ),
          dropoffs: (
            <section className="card intake-form">
              <h2>{w.dropoffs}</h2>
              {write && (
                <Link
                  className="btn btn-primary"
                  href={'/intake?seller=' + id.data + '#new-seller'}
                >
                  {all.intake.receive}
                </Link>
              )}
              <ul className="seller-workspace-list">
                {dropoffs.items.map((bag) => (
                  <li key={bag.id}>
                    <div>
                      <Link
                        className="text-link"
                        href={'/intake/bags/' + bag.id + '/inspect'}
                      >
                        {all.intake.bag} K-{bag.reference}
                      </Link>
                      <small>
                        <EventTime
                          value={bag.received_at}
                          locale={ctx.locale}
                        />
                      </small>
                      {bag.note && <p>{bag.note}</p>}
                    </div>
                    <Link className="text-link" href={'/intake/bags/' + bag.id}>
                      {all.intake.label}
                    </Link>
                  </li>
                ))}
              </ul>
              {!dropoffs.items.length && <p>{w.noDropoffs}</p>}
              <nav
                className="seller-workspace-actions"
                aria-label={all.intake.bagPages}
              >
                {dropoffs.hasNewer && dropoffs.items[0] && (
                  <Link
                    href={
                      sellerPath +
                      '?newer=' +
                      dropoffs.items[0].reference +
                      '#seller-dropoffs'
                    }
                  >
                    {w.previous}
                  </Link>
                )}
                {dropoffs.hasOlder && dropoffs.items.at(-1) && (
                  <Link
                    href={
                      sellerPath +
                      '?older=' +
                      dropoffs.items.at(-1)!.reference +
                      '#seller-dropoffs'
                    }
                  >
                    {w.next}
                  </Link>
                )}
              </nav>
            </section>
          ),
          items: (
            <SellerItemsTable
              client={ctx.client}
              tenant={tenant.id}
              seller={id.data}
              query={query}
              all={all}
              locale={ctx.locale}
              currency={currency}
            />
          ),
          economy: (
            <>
              <section className="card intake-form seller-economy">
                <dl className="seller-economy-balances">
                  <div className="seller-economy-available">
                    <dt>{all.sellerEconomy.available}</dt>
                    <dd>{money(balance.availableOre)}</dd>
                    <small>{all.sellerEconomy.availableHint}</small>
                  </div>
                  <div>
                    <dt>{l.reserved}</dt>
                    <dd>{money(balance.reservedOre)}</dd>
                  </div>
                  <div>
                    <dt>{all.sellerEconomy.credited}</dt>
                    <dd>{money(balance.creditedOre)}</dd>
                  </div>
                  <div>
                    <dt>{all.sellerEconomy.paid}</dt>
                    <dd>{money(balance.paidOre)}</dd>
                  </div>
                </dl>
                <SellerEconomyTabs
                  label={w.economy}
                  initial={
                    query.ledgerPage !== undefined ||
                    query.feePage !== undefined
                      ? 'history'
                      : 'payouts'
                  }
                  tabs={[
                    {
                      id: 'payouts',
                      label: all.payouts.title,
                      content: (
                        <div className="seller-payouts seller-economy-content">
                          <h2>{all.payouts.title}</h2>
                          {write && balance.availableOre > 0 && (
                            <>
                              <h3>{all.payouts.requestHeading}</h3>
                              <PayoutRequestForm
                                fixedSeller
                                key={`${tenant.id}-${id.data}-${balance.availableOre}`}
                                tenantId={tenant.id}
                                currency={currency}
                                sellers={[
                                  {
                                    id: id.data,
                                    name: seller.data.name,
                                    availableOre: balance.availableOre,
                                  },
                                ]}
                                d={all.payouts}
                                intake={all.intake}
                              />
                            </>
                          )}
                          <p>{all.payouts.notice}</p>
                          {payouts.length === 0 && <p>{all.payouts.empty}</p>}
                          {payouts.map((p) => (
                            <section key={p.id} className="intake-notice">
                              <strong>
                                {money(p.amount_ore)} ·{' '}
                                {all.payouts.statuses[p.status]}
                              </strong>
                              <p>
                                <EventTime
                                  value={p.requested_at}
                                  locale={ctx.locale}
                                />
                                {p.payment_reference
                                  ? ` · ${p.payment_reference}`
                                  : ''}
                              </p>
                              {write &&
                                (p.status === 'requested' ||
                                  p.status === 'approved') && (
                                  <PayoutDecision
                                    key={`${p.id}-${p.status}`}
                                    tenantId={tenant.id}
                                    payoutId={p.id}
                                    status={p.status}
                                    d={all.payouts}
                                    intake={all.intake}
                                  />
                                )}
                            </section>
                          ))}
                        </div>
                      ),
                    },
                    {
                      id: 'history',
                      label: all.sellerProfile.transactions,
                      content: (
                        <div
                          id="seller-ledger"
                          className="seller-economy-content"
                        >
                          <h2>{all.sellerProfile.transactions}</h2>
                          <p className="seller-economy-hint">{l.intro}</p>
                          {ledger.legacy ? (
                            <p>{l.recentOnly}</p>
                          ) : (
                            ledger.total > 0 && (
                              <p>
                                {l.showingRange
                                  .replace(
                                    '{from}',
                                    String(ledger.page * ledger.limit + 1),
                                  )
                                  .replace(
                                    '{to}',
                                    String(
                                      ledger.page * ledger.limit +
                                        ledger.items.length,
                                    ),
                                  )
                                  .replace('{total}', String(ledger.total))}
                              </p>
                            )
                          )}
                          {ledger.items.length === 0 && <p>{l.empty}</p>}
                          {ledger.items.length > 0 && (
                            <SellerLedgerTable
                              entries={ledger.items}
                              currency={currency}
                              locale={ctx.locale}
                              d={all}
                            />
                          )}
                          {!ledger.legacy && ledger.total > ledger.limit && (
                            <nav
                              className="row wrap"
                              aria-label={all.sellerProfile.transactions}
                            >
                              {ledger.page > 0 && (
                                <Link
                                  className="btn btn-secondary"
                                  href={`${sellerPath}?ledgerPage=${ledger.page - 1}#seller-economy-history`}
                                >
                                  {l.newer}
                                </Link>
                              )}
                              {(ledger.page + 1) * ledger.limit <
                                ledger.total && (
                                <Link
                                  className="btn btn-secondary"
                                  href={`${sellerPath}?ledgerPage=${ledger.page + 1}#seller-economy-history`}
                                >
                                  {l.older}
                                </Link>
                              )}
                            </nav>
                          )}
                          <ConsignmentFeeHistory
                            fees={fees}
                            tenantId={tenant.id}
                            sellerId={id.data}
                            writable={write}
                            admin={
                              tenant.role === 'owner' || tenant.role === 'admin'
                            }
                            d={all}
                            locale={ctx.locale}
                            page={feePageValue.data}
                            base={sellerPath}
                            staff
                          />
                        </div>
                      ),
                    },
                    {
                      id: 'statements',
                      label: st.title,
                      content: (
                        <div className="seller-economy-content">
                          <h2>{st.title}</h2>
                          <p className="seller-economy-hint">{st.intro}</p>
                          {statements.length === 0 && <p>{st.empty}</p>}
                          {statements.length > 0 && (
                            <ul className="seller-statement-list">
                              {statements.map((s) => (
                                <li key={s.id}>
                                  <div>
                                    <Link
                                      className="text-link"
                                      href={`/intake/statements/${s.id}`}
                                    >
                                      {statementTitle(s, st)} {s.number}
                                    </Link>
                                    <span>
                                      {when(s.period_from)} –{' '}
                                      {when(
                                        new Date(
                                          Date.parse(s.period_to) - 1,
                                        ).toISOString(),
                                      )}
                                    </span>
                                  </div>
                                  <div>
                                    <small>{st.closing}</small>
                                    <strong>{money(s.closing_ore)}</strong>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          )}
                          {write && (
                            <>
                              <h3>{st.issueHeading}</h3>
                              <p className="seller-economy-hint">
                                {st.issueHint}
                              </p>
                              <StatementForm
                                tenantId={tenant.id}
                                sellerId={id.data}
                                defaultFrom={statementPeriod.from}
                                defaultTo={statementPeriod.to}
                                d={st}
                                intake={all.intake}
                              />
                            </>
                          )}
                        </div>
                      ),
                    },
                    ...(['owner', 'admin'].includes(tenant.role)
                      ? [
                          {
                            id: 'adjust',
                            label: l.adjustHeading,
                            content: (
                              <div className="seller-economy-content seller-economy-adjust">
                                <h2>{l.adjustHeading}</h2>
                                <p className="seller-economy-hint">
                                  {l.adjustHint}
                                </p>
                                <LedgerAdjustForm
                                  tenantId={tenant.id}
                                  sellerId={id.data}
                                  d={l}
                                  intake={all.intake}
                                />
                              </div>
                            ),
                          },
                        ]
                      : []),
                  ]}
                />
              </section>
            </>
          ),
          terms: (
            <>
              <section className="card intake-form">
                <h2>{all.agreements.current}</h2>
                {agreement.data ? (
                  <>
                    <h3>
                      {agreement.data.title} · {all.agreements.version}{' '}
                      {agreement.data.version}
                    </h3>
                    <p>
                      {evidence.data?.length
                        ? all.agreements.available
                        : all.agreements.missing}
                    </p>
                    <details>
                      <summary>{all.agreements.view}</summary>
                      <p
                        style={{ whiteSpace: 'pre-wrap' }}
                        lang={intlLocale(agreement.data.language)}
                      >
                        {agreement.data.body}
                      </p>
                    </details>
                    <SellerAgreementPdf
                      key={agreement.data.id}
                      tenantId={tenant.id}
                      sellerId={id.data}
                      agreement={
                        agreement.data as import('@/components/intake/seller-agreement-fields').AgreementSummary
                      }
                      initialText={evidence.data?.[0]?.translation_id}
                      d={all.agreements}
                    />
                    {evidence.data?.map((e) => (
                      <p key={e.id}>
                        <EventTime value={e.recorded_at} locale={ctx.locale} />{' '}
                        ·{' '}
                        {
                          localeNames[
                            (agreement.data!.translations.find(
                              (t) => t.id === e.translation_id,
                            )?.language ??
                              agreement.data!
                                .language) as keyof typeof localeNames
                          ]
                        }{' '}
                        ·{' '}
                        {e.source === 'seller_portal'
                          ? `${all.sellerAgreement.acceptedBy} ${e.reference}`
                          : e.reference}
                      </p>
                    ))}
                    {write && (
                      <details
                        className="seller-disclosure"
                        open={!evidence.data?.length}
                      >
                        <summary>{all.agreements.evidenceHeading}</summary>
                        <EvidenceRecorder
                          key={agreement.data.id}
                          tenantId={tenant.id}
                          sellerId={id.data}
                          agreementId={agreement.data.id}
                          agreement={
                            agreement.data as import('@/lib/engine/intake').SellerAgreement
                          }
                          d={all}
                        />
                      </details>
                    )}
                  </>
                ) : (
                  <p>{all.agreements.none}</p>
                )}
                <Link className="text-link" href="/intake/agreements">
                  {all.agreements.manage}
                </Link>
              </section>
              <section className="card intake-form">
                <h2>{d.effective}</h2>

                <p role="status">
                  <strong>
                    {d.commissionRatePercent}: {terms.commissionRatePercent} %
                  </strong>{' '}
                  ·{' '}
                  {terms.overrides.commissionRatePercent
                    ? d.override
                    : d.fromPolicy}
                </p>
                <p role="status">
                  <strong>
                    {d.commissionBasis}: {d[terms.commissionBasis]}
                  </strong>{' '}
                  ·{' '}
                  {terms.overrides.commissionBasis ? d.override : d.fromPolicy}
                </p>
                {terms.notes && <p>{terms.notes}</p>}

                {write && (
                  <details className="seller-disclosure">
                    <summary>{all.sellerProfile.editTerms}</summary>
                    <div className="seller-disclosure-body">
                      <p>{d.intro}</p>
                      <p>{d.publishHint}</p>
                      <SellerTermsForm
                        key={terms.sellerTermsId ?? 'none'}
                        tenantId={tenant.id}
                        sellerId={id.data}
                        current={terms}
                        leaveUnsaved={all.leaveUnsaved}
                        d={d}
                        intake={all.intake}
                      />
                    </div>
                  </details>
                )}
              </section>
              <details className="card seller-section">
                <summary>{d.history}</summary>
                <div className="seller-disclosure-body">
                  {history.length === 0 && <p>{d.noHistory}</p>}
                  {history.map((v) => (
                    <p key={v.id}>
                      {d.version} {v.version} ·{' '}
                      <EventTime value={v.created_at} locale={ctx.locale} /> ·{' '}
                      {v.commission_rate_percent === null
                        ? d.usePolicy
                        : `${v.commission_rate_percent} %`}{' '}
                      ·{' '}
                      {v.commission_basis ? d[v.commission_basis] : d.usePolicy}
                      {v.notes ? ` · ${v.notes}` : ''}
                    </p>
                  ))}
                </div>
              </details>
            </>
          ),
          communication: (
            <>
              <section className="card intake-form">
                <h2>{c.title}</h2>
                <div className="seller-disclosure-body">
                  {write && (
                    <>
                      <h3>{c.sendHeading}</h3>
                      <SellerWelcome
                        tenantId={tenant.id}
                        sellerId={id.data}
                        status={welcomeStatus}
                        hasEmail={Boolean(seller.data.email)}
                        d={c}
                        failure={all.intake.failed}
                        retry={all.intake.retry}
                      />

                      <CommunicationForm
                        tenantId={tenant.id}
                        sellerId={id.data}
                        references={references}
                        d={c}
                        intake={all.intake}
                        leaveUnsaved={all.leaveUnsaved}
                      />
                    </>
                  )}
                  {communicationHistory.total === 0 ? (
                    <p>{c.empty}</p>
                  ) : (
                    <details
                      className="seller-message-history"
                      open={!write || query.messagesPage !== undefined}
                    >
                      <summary>
                        {c.title} ({communicationHistory.total})
                      </summary>
                      {communications.length > 0 ? (
                        <p>
                          {c.showingRange
                            .replace(
                              '{from}',
                              String(
                                communicationHistory.page *
                                  communicationHistory.limit +
                                  1,
                              ),
                            )
                            .replace(
                              '{to}',
                              String(
                                communicationHistory.page *
                                  communicationHistory.limit +
                                  communications.length,
                              ),
                            )
                            .replace(
                              '{total}',
                              String(communicationHistory.total),
                            )}
                        </p>
                      ) : (
                        <p>{c.pageEmpty}</p>
                      )}
                      {communications.map((m) => (
                        <details key={m.id}>
                          <summary>
                            <EventTime
                              value={m.queued_at}
                              locale={ctx.locale}
                            />{' '}
                            · {c.kinds[m.kind]} ·{' '}
                            {m.channel === 'push'
                              ? `${all.sellerPush.channel} · ${m.status === 'sent' ? all.sellerPush.providerSent : c.outcomes[m.status]}`
                              : c.outcomes[m.status]}{' '}
                            · {m.subject}
                          </summary>
                          <pre
                            style={{
                              whiteSpace: 'pre-wrap',
                              overflowWrap: 'anywhere',
                            }}
                          >
                            {m.body}
                          </pre>
                        </details>
                      ))}
                      {(communicationHistory.page > 0 ||
                        communicationHistory.total >
                          communicationHistory.limit) && (
                        <nav className="row wrap" aria-label={c.title}>
                          {communicationHistory.page > 0 && (
                            <HistoryLink
                              className="btn btn-secondary"
                              href={messagePageHref(
                                communicationHistory.page - 1,
                              )}
                            >
                              {c.newer}
                            </HistoryLink>
                          )}
                          {(communicationHistory.page + 1) *
                            communicationHistory.limit <
                            communicationHistory.total && (
                            <HistoryLink
                              className="btn btn-secondary"
                              href={messagePageHref(
                                communicationHistory.page + 1,
                              )}
                            >
                              {c.older}
                            </HistoryLink>
                          )}
                          {communicationHistory.page > 1 && (
                            <HistoryLink
                              className="text-link"
                              href={messagePageHref(0)}
                            >
                              {c.latest}
                            </HistoryLink>
                          )}
                        </nav>
                      )}
                    </details>
                  )}
                </div>
              </section>
              {write && (
                <details className="card seller-section">
                  <summary>{all.printing.onboardingSlip}</summary>
                  <div className="seller-disclosure-body">
                    <p>{all.printing.onboardingHint}</p>
                    <PrintJobButton
                      tenantId={tenant.id}
                      printers={printers}
                      kind="onboarding"
                      referenceKind="seller"
                      referenceId={id.data}
                      d={all.printing}
                      intake={all.intake}
                    />
                  </div>
                </details>
              )}
            </>
          ),
          details: (
            <>
              {canReadBank && (
                <section className="card seller-section" id="seller-bank">
                  <h2>{all.sellerBank.title}</h2>
                  {bank ? (
                    <SellerBankAccount bank={bank} d={all} />
                  ) : (
                    <p>{all.sellerBank.empty}</p>
                  )}
                  <p className="muted">{all.sellerBank.profileHint}</p>
                </section>
              )}
              <section className="card intake-form">
                {(profile.addressLine1 ||
                  profile.addressLine2 ||
                  profile.postalCode ||
                  profile.city ||
                  profile.country) && (
                  <p>
                    {[
                      profile.addressLine1,
                      profile.addressLine2,
                      [profile.postalCode, profile.city]
                        .filter(Boolean)
                        .join(' '),
                      profile.country,
                    ]
                      .filter(Boolean)
                      .join(', ')}
                  </p>
                )}
                <p>
                  {all.sellerDetails.language}:{' '}
                  {isLocale(profile.language)
                    ? localeNames[profile.language]
                    : `${all.sellerDetails.followStore} (${localeNames[storeLanguage]})`}
                </p>
                {profile.sellerType === 'business' && (
                  <SellerBusinessSummary
                    d={all.sellerDetails.business}
                    business={profile.business}
                  />
                )}
                {profile.nationalId && (
                  <p>
                    <strong>{all.sellerDetails.nationalId}</strong>:{' '}
                    {profile.nationalId}
                  </p>
                )}
                {profile.notes && (
                  <p className="seller-internal-note">
                    <strong>{all.sellerDetails.notes}</strong>
                    <br />
                    {profile.notes}
                  </p>
                )}
                {mailStatus && (
                  <StoreMailStatus
                    current={mailStatus}
                    d={all.storeMail}
                    locale={ctx.locale}
                  />
                )}
                {write && (
                  <details className="seller-disclosure">
                    <summary>{all.sellerDetails.edit}</summary>
                    <div className="seller-disclosure-body">
                      <SellerProfileForm
                        key={seller.data.profile_revision}
                        tenantId={tenant.id}
                        sellerId={id.data}
                        revision={seller.data.profile_revision}
                        profile={profile}
                        d={all.sellerDetails}
                        intake={all.intake}
                        storeLanguage={localeNames[storeLanguage]}
                        leaveUnsaved={all.leaveUnsaved}
                        agreement={agreement.data}
                        agreementAccepted={Boolean(evidence.data?.length)}
                        agreements={all.agreements}
                      />
                    </div>
                  </details>
                )}
              </section>
              {profileHistory.data.length > 0 && (
                <details className="card seller-section">
                  <summary>{all.sellerDetails.history}</summary>
                  <div className="seller-disclosure-body">
                    {profileHistory.data.map((row) => {
                      const previous = sellerProfileBody.parse(row.profile)
                      return (
                        <details key={row.id}>
                          <summary>
                            <EventTime
                              value={row.created_at}
                              locale={ctx.locale}
                            />{' '}
                            · {previous.name}
                          </summary>
                          <p>
                            {[previous.email, previous.phone]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                          <p>
                            {[
                              previous.addressLine1,
                              previous.addressLine2,
                              previous.postalCode,
                              previous.city,
                              previous.country,
                            ]
                              .filter(Boolean)
                              .join(', ')}
                          </p>
                          <p>
                            {all.sellerDetails.language}:{' '}
                            {isLocale(previous.language)
                              ? localeNames[previous.language]
                              : all.sellerDetails.followStore}
                          </p>
                          {previous.sellerType === 'business' && (
                            <SellerBusinessSummary
                              d={all.sellerDetails.business}
                              business={previous.business}
                            />
                          )}
                          {previous.notes && (
                            <p>
                              <strong>{all.sellerDetails.notes}</strong>:{' '}
                              {previous.notes}
                            </p>
                          )}
                          {previous.nationalId && (
                            <p>
                              <strong>{all.sellerDetails.nationalId}</strong>:{' '}
                              {previous.nationalId}
                            </p>
                          )}
                        </details>
                      )
                    })}
                  </div>
                </details>
              )}
              {['owner', 'admin'].includes(tenant.role) && (
                <div className="grid gap-3">
                  <Link
                    className="text-link"
                    href={`/intake/sellers/${id.data}/privacy`}
                  >
                    {all.sellerPrivacy.title}
                  </Link>
                  <a
                    className="text-link"
                    href={`/api/sellers/${id.data}/export`}
                  >
                    {all.intake.exportSellerData}
                  </a>
                </div>
              )}
            </>
          ),
        }}
      />
    </div>
  )
}

export const generateMetadata = () =>
  platformPageMetadata((d) => d.sellersList.title)
