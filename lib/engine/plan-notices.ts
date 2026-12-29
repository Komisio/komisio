import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { dictionary, intlLocale, resolveLocale } from '../i18n'
import { trialLabel, trialDeadline } from '../platform/trial-countdown'
import { hostedPrice } from '../platform/hosted-prices'
import {
  loadPlanEmailPack,
  type PlanEmailPack,
} from '../platform/plan-email-pack'
import { sendSellerEmailWithId } from '../platform/seller-email'

// Trial and grace notices to store owners (ONBOARDING-AND-PLANS.md, slice
// 2). The database says what is due and records what was sent, once per
// store and kind; the text is a fixed template in the owner's language; the
// transport is the allowlisted pilot e-mail.
export const noticeKinds = [
  'first_charge',
  'trial_start',
  'trial_month',
  'trial_week',
  'trial_tomorrow',
  'trial_ended',
  'grace_week',
] as const
export type NoticeKind = (typeof noticeKinds)[number]
const dueRow = z.object({
  tenant_id: z.uuid(),
  store_name: z.string(),
  kind: z.enum(noticeKinds),
  deadline: z.string().nullable(),
  days_left: z.number().int().nonnegative().nullish(),
  locale: z.string(),
  hosted: z.boolean().optional(),
  country: z.string().nullable().optional(),
  emails: z.array(z.string()),
})
export type DueNotice = z.infer<typeof dueRow>

export async function readDueNotices(client: SupabaseClient) {
  const r = await client.rpc('due_plan_notices')
  if (r.error) throw new Error('FORBIDDEN')
  return z.array(dueRow).parse(r.data)
}

/** Pure: subject and text for one notice, fixed wording, no HTML. */
export function renderNotice(notice: DueNotice, origin: string) {
  const locale = resolveLocale(undefined, notice.locale)
  const t = dictionary(locale).planNotices
  const trial =
    notice.kind === 'trial_month' ||
    notice.kind === 'trial_start' ||
    (notice.hosted &&
      (notice.kind === 'trial_week' || notice.kind === 'trial_tomorrow'))
  const date = !notice.deadline
    ? ''
    : trial
      ? trialDeadline(notice.deadline, intlLocale(locale))
      : new Date(notice.deadline).toLocaleDateString(intlLocale(locale), {
          timeZone: 'Europe/Stockholm',
        })
  const fill = (s: string) =>
    s
      .replace('{date}', date)
      .replace('{link}', `${origin}/settings`)
      .replace('{store}', () => notice.store_name)
  if (notice.kind === 'first_charge') {
    const { hosted: h, manageSubscription } = dictionary(locale).plans
    const price = hostedPrice(notice.country)
    return {
      subject: fill(h.reminder),
      text: [
        notice.store_name,
        fill(h.booked),
        price && h.rate.replace('{price}', price),
        manageSubscription,
        origin + '/settings?tab=store#subscription',
        t.footer,
      ]
        .filter(Boolean)
        .join('\n\n'),
    }
  }
  if (
    notice.hosted ||
    notice.kind === 'trial_start' ||
    notice.kind === 'trial_month'
  ) {
    const h = dictionary(locale).plans.hosted
    const price = hostedPrice(notice.country)
    const grace = notice.kind === 'grace_week'
    const ended = notice.kind === 'trial_ended'
    const subject =
      trial && notice.kind !== 'trial_start' && notice.days_left != null
        ? trialLabel(h, notice.days_left) + ' · {store}'
        : notice.kind === 'trial_start' || notice.kind === 'trial_month'
          ? h.subject
          : t[notice.kind].subject
    const parts = [
      notice.store_name,
      grace ? fill(h.grace) : ended ? h.paused : fill(h.trial),
      !grace && (price ? h.offer.replace('{price}', price) : h.country),
      h.free,
      origin + '/settings?tab=store#subscription',
      t.footer,
    ]
    return { subject: fill(subject), text: parts.filter(Boolean).join('\n\n') }
  }
  const body = t[notice.kind]
  return {
    subject: fill(body.subject),
    text: `${fill(body.text)}\n\n${fill(t.footer)}`,
  }
}

// The scheduled command supplies the trusted origin and reads the pack once.
// Never feed rendered content back through the substitution pass.
export function renderOperatorNotice(
  notice: DueNotice,
  origin: string,
  pack: PlanEmailPack | null,
) {
  if (!pack || !notice.hosted || !notice.deadline)
    return renderNotice(notice, origin)
  const locale = resolveLocale(undefined, notice.locale)
  const price = hostedPrice(notice.country)
  const stage =
    notice.kind === 'trial_tomorrow' && notice.days_left === 0
      ? 'trial_today'
      : notice.kind
  const template =
    pack.templates[[locale, stage, price ? 'price' : 'country'].join('.')]
  if (
    !template ||
    (notice.days_left == null && JSON.stringify(template).includes('{{days}}'))
  )
    return renderNotice(notice, origin)

  const date = new Date(notice.deadline)
  const zone = { timeZone: 'Europe/Stockholm' }
  const tag = intlLocale(locale)
  const long = date.toLocaleDateString(tag, { ...zone, dateStyle: 'long' })
  const time = date.toLocaleTimeString(tag, {
    ...zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  })
  const midnight =
    date.toLocaleTimeString('en-GB', { ...zone, hourCycle: 'h23' }) ===
    '00:00:00'
  const profile = !price && stage.startsWith('trial_')
  const values: Record<string, string> = {
    store: notice.store_name.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' '),
    date: long,
    shortDate: date.toLocaleDateString(tag, {
      ...zone,
      day: 'numeric',
      month: 'long',
    }),
    deadline: midnight ? long : long + ' ' + time,
    timestamp: long + ' ' + time,
    days: String(notice.days_left ?? ''),
    price:
      (locale === 'sv' ? price?.replace(/ SEK$/, ' kr') : price)?.replace(
        ' ',
        '\u00a0',
      ) ?? '',
    url: new URL(
      profile
        ? '/settings?tab=profile#profile-country'
        : '/settings?tab=store#subscription',
      origin,
    ).href,
  }
  const fill = (source: string, html = false) =>
    source.replace(/\{\{([a-zA-Z]+)\}\}/g, (_, key: string) => {
      const value = values[key]
      return html
        ? value
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;')
            .replaceAll("'", '&#39;')
        : value
    })
  return {
    subject: fill(template.subject),
    text: fill(template.text),
    html: fill(template.html, true),
    inlineImages: pack.images,
  }
}

/**
 * Sends every due notice to the store's owners and records the outcome.
 * One record per store and kind; a store with no owner address is recorded
 * as `none` so it is not retried every day.
 */
export async function sendDueNotices(
  client: SupabaseClient,
  origin: string,
  env: Record<string, string | undefined> = process.env,
  transport = sendSellerEmailWithId,
) {
  const pack = loadPlanEmailPack(env.KOMISIO_PLAN_EMAIL)
  const due = await readDueNotices(client)
  const results: { tenantId: string; kind: NoticeKind; delivery: string }[] = []
  for (const notice of due) {
    const message = renderOperatorNotice(notice, origin, pack)
    let delivery = 'none'
    if (notice.emails.length > 0) {
      const outcomes = await Promise.all(
        notice.emails.map((to) =>
          transport(
            {
              communicationId: `plan-notice/${notice.tenant_id}/${notice.kind}/${to}`,
              to,
              ...message,
            },
            env,
          ),
        ),
      )
      const statuses = outcomes.map((o) => o.status)
      delivery = statuses.includes('sent')
        ? 'sent'
        : statuses.includes('unconfirmed')
          ? 'unconfirmed'
          : statuses.includes('failed')
            ? 'failed'
            : statuses.includes('restricted')
              ? 'restricted'
              : 'manual'
    }
    const r = await client.rpc('record_plan_notice', {
      p_tenant: notice.tenant_id,
      p_kind: notice.kind,
      p_recipients: notice.emails.length,
      p_delivery: delivery,
    })
    if (r.error) throw new Error(r.error.message)
    results.push({ tenantId: notice.tenant_id, kind: notice.kind, delivery })
  }
  return results
}
