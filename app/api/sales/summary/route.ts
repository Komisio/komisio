import { z } from 'zod'
import { dictionary } from '@/lib/i18n'
import { allowsRecipient } from '@/lib/platform/email-allowlist'
import {
  saleSummaryMailAvailable,
  sendSellerEmailWithId,
} from '@/lib/platform/seller-email'
import {
  claimSaleSummaryMail,
  reportSaleSummaryMail,
  type MailReport,
} from '@/lib/engine/sale-summary-mail'
import { platformContext } from '@/lib/platform/context'
import { readSaleSummary } from '@/lib/engine/sale-summary'
import {
  renderSaleSummaryPdf,
  saleSummaryPdfResponse,
} from '@/lib/documents/sale-summary-pdf'

export const runtime = 'nodejs'
const query = z.object({ tenant: z.uuid(), sale: z.uuid() })
export async function GET(request: Request) {
  const fail = (status: number) =>
    new Response(null, {
      status,
      headers: { 'Cache-Control': 'private, no-store' },
    })
  if (process.env.KOMISIO_INTAKE_ENABLED !== 'true') return fail(404)
  const parsed = query.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  )
  if (!parsed.success) return fail(400)
  try {
    const ctx = await platformContext()
    if (
      !ctx ||
      !ctx.user.email_confirmed_at ||
      ctx.mfaRequired ||
      ctx.user.app_metadata.komisio_password_recovery_pending === true
    )
      return fail(401)
    if (
      !ctx.active ||
      !['owner', 'admin', 'staff', 'readonly'].includes(ctx.active.role)
    )
      return fail(403)
    if (ctx.active.id !== parsed.data.tenant) return fail(409)
    const summary = await readSaleSummary(
      ctx.client,
      ctx.active,
      parsed.data.sale,
      ctx.locale,
    )
    if (!summary) return fail(404)
    return saleSummaryPdfResponse(
      await renderSaleSummaryPdf(summary),
      summary.id,
    )
  } catch {
    return fail(503)
  }
}

const mail = z.strictObject({
  ...query.shape,
  requestId: z.uuid(),
  recipient: z.email().max(254),
})

export async function POST(request: Request) {
  const reply = (status: MailReport, code: number) =>
    Response.json(
      { status },
      {
        status: code,
        headers: { 'Cache-Control': 'private, no-store' },
      },
    )
  const fail = (code: number) => reply('failed', code)
  if (
    process.env.KOMISIO_INTAKE_ENABLED !== 'true' ||
    !saleSummaryMailAvailable()
  )
    return fail(404)
  const origin = process.env.NEXT_PUBLIC_APP_URL
  if (!origin || request.headers.get('origin') !== new URL(origin).origin)
    return fail(403)
  if (
    request.headers.get('content-type')?.split(';')[0].trim() !==
    'application/json'
  )
    return fail(415)
  const parsed = mail.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return fail(400)
  const { tenant, sale, recipient, requestId } = parsed.data
  let claimed = false
  try {
    const ctx = await platformContext()
    if (
      !ctx?.user.email_confirmed_at ||
      ctx.mfaRequired ||
      ctx.user.app_metadata.komisio_password_recovery_pending === true
    )
      return fail(401)
    if (
      ctx.support ||
      !ctx.active ||
      !['owner', 'admin', 'staff'].includes(ctx.active.role)
    )
      return fail(403)
    if (ctx.active.id !== tenant) return fail(409)
    if (
      !allowsRecipient(
        process.env.SELLER_EMAIL_ALLOWLIST ??
          process.env.INVITATION_EMAIL_ALLOWLIST,
        recipient,
      )
    )
      return fail(403)
    const summary = await readSaleSummary(ctx.client, ctx.active, sale, 'en')
    if (!summary) return fail(404)
    if (summary.status !== 'completed') return fail(409)
    const pdf = await renderSaleSummaryPdf(summary)
    const d = dictionary(summary.locale).saleSummary
    const grant = await claimSaleSummaryMail(
      ctx.client,
      tenant,
      sale,
      requestId,
    )
    if (grant.kind === 'limit') return fail(429)
    if (grant.kind === 'duplicate') return reply('unconfirmed', 409)
    claimed = true
    const result = await sendSellerEmailWithId({
      communicationId: grant.dispatch,
      to: recipient,
      subject: d.title,
      text: d.mail.body + '\n\n' + d.notice,
      saleSummaryPdf: pdf,
    })
    const status =
      result.status === 'sent' || result.status === 'unconfirmed'
        ? result.status
        : 'failed'
    await reportSaleSummaryMail(ctx.client, tenant, grant.dispatch, status)
    return reply(status, status === 'sent' ? 200 : 502)
  } catch {
    // A committed claim is never reused, even if the outcome write failed.
    return claimed ? reply('unconfirmed', 503) : fail(503)
  }
}
