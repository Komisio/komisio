import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'

export type MailReport = 'sent' | 'failed' | 'unconfirmed'
const history = z.array(
  z.object({
    actor: z.string(),
    at: z.iso.datetime({ offset: true }),
    status: z.enum(['sent', 'failed', 'unconfirmed']),
  }),
)

export async function saleSummaryMailHistory(
  client: SupabaseClient,
  tenant: string,
  sale: string,
) {
  const { data, error } = await client.rpc('sale_summary_mail_history', {
    p_tenant: tenant,
    p_sale: sale,
  })
  const parsed = history.safeParse(data)
  return error || !parsed.success ? null : parsed.data
}

// Keep recipient information entirely outside the persistence boundary.
export async function claimSaleSummaryMail(
  client: SupabaseClient,
  tenant: string,
  sale: string,
  requestId: string,
) {
  const { data, error } = await client.rpc('claim_sale_summary_mail', {
    p_tenant: tenant,
    p_sale: sale,
    p_request: requestId,
  })
  if (error?.message === 'EMAIL_DAILY_CAP') return { kind: 'limit' } as const
  if (error) throw new Error('Claim unavailable')
  if (data === null) return { kind: 'duplicate' } as const
  return { kind: 'claimed', dispatch: z.uuid().parse(data) } as const
}

export async function reportSaleSummaryMail(
  client: SupabaseClient,
  tenant: string,
  dispatch: string,
  status: MailReport,
) {
  const { error } = await client.rpc('report_sale_summary_mail', {
    p_tenant: tenant,
    p_dispatch: dispatch,
    p_status: status,
  })
  if (error) throw new Error('Report unavailable')
}
