import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { renderNotice, sendDueNotices } from '../../lib/engine/plan-notices'
import { dictionary, locales } from '../../lib/i18n'
import {
  trialLabel,
  trialStage,
  trialDeadline,
} from '../../lib/platform/trial-countdown'

const notice = {
  tenant_id: '10000000-0000-4000-8000-000000000001',
  store_name: 'Sample',
  kind: 'trial_month' as const,
  deadline: '2027-01-31T23:00:00Z',
  locale: 'sv',
  country: 'SE',
  hosted: true,
  days_left: 30,
  emails: ['owner@example.test', 'co-owner@example.test'],
}
const origin = 'https://app.example.test'

describe('hosted trial countdown', () => {
  it.each([
    [31, 'early'],
    [30, 'month'],
    [15, 'month'],
    [14, 'soon'],
    [4, 'soon'],
    [3, 'final'],
    [1, 'final'],
    [0, 'final'],
  ] as const)('uses the right emphasis at %i days', (days, stage) => {
    expect(trialStage(days)).toBe(stage)
  })
  it('distinguishes a partial final day from one day left', () => {
    const h = dictionary('sv').plans.hosted
    expect(trialLabel(h, 1)).toBe('1 dag kvar av gratisperioden')
    expect(trialLabel(h, 0)).toBe('Gratisperioden slutar i dag')
    expect(trialDeadline(notice.deadline, 'sv-SE')).toContain(
      '2027-02-01 00:00',
    )
    expect(trialDeadline('2027-06-30T22:15:00Z', 'sv-SE')).toContain(
      '2027-07-01 00:15',
    )
  })
  it.each(locales)(
    'uses the same count in the banner and owner email for %s',
    (locale) => {
      const h = dictionary(locale).plans.hosted
      for (const [days_left, kind] of [
        [30, 'trial_month'],
        [25, 'trial_month'],
        [6, 'trial_week'],
        [1, 'trial_tomorrow'],
        [0, 'trial_tomorrow'],
      ] as const) {
        const result = renderNotice(
          { ...notice, locale, kind, days_left },
          origin,
        )
        expect(result.subject).toContain(trialLabel(h, days_left))
        expect(result.subject).toContain('Sample')
        expect(result.text).toContain('299 SEK')
        expect(result.text).toContain(h.free)
        expect(result.text).toContain('/settings?tab=store#subscription')
        expect(result.subject + result.text).not.toContain('{')
      }
    },
  )
  it('does not assume Swedish pricing when a country is missing', () => {
    const result = renderNotice({ ...notice, country: null }, origin)
    expect(result.subject).toContain('30 dagar kvar')
    expect(result.text).toContain('Ange land')
    expect(result.text).toContain('Du betalar bara om du själv')
    expect(result.text).not.toContain('SEK')
  })
  it('delivers the 30-day reminder to both owners with distinct, stable delivery IDs', async () => {
    const rpc = vi.fn(async (fn: string) => ({
      data: fn === 'due_plan_notices' ? [notice] : true,
      error: null,
    }))
    const mail = vi.fn(
      async (input: {
        to: string
        subject: string
        communicationId: string
      }) => {
        expect(input.subject).toContain('30 dagar kvar')
        expect(input.communicationId).toBe(
          'plan-notice/' + notice.tenant_id + '/trial_month/' + input.to,
        )
        return { status: 'sent' as const, providerMessageId: 'synthetic' }
      },
    )
    await sendDueNotices({ rpc } as unknown as SupabaseClient, origin, {}, mail)
    expect(mail.mock.calls.map(([m]) => m.to)).toEqual(notice.emails)
    expect(rpc).toHaveBeenLastCalledWith('record_plan_notice', {
      p_tenant: notice.tenant_id,
      p_kind: 'trial_month',
      p_recipients: 2,
      p_delivery: 'sent',
    })
  })
})
