import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { renderNotice, sendDueNotices } from '../../lib/engine/plan-notices'

const tenant = '10000000-0000-4000-8000-000000000001'
const notice = {
  tenant_id: tenant,
  store_name: 'Preloved',
  kind: 'trial_week' as const,
  deadline: '2026-10-14T21:59:59+00:00',
  locale: 'sv',
  emails: ['owner@example.test', 'second@example.test'],
}

describe('plan notices', () => {
  it('renders fixed wording with the store, the date and the settings link', () => {
    const sv = renderNotice(notice, 'https://app.example.test')
    expect(sv.subject).toContain('Preloved')
    expect(sv.text).toContain('2026-10-14')
    expect(sv.text).toContain('https://app.example.test/settings')
    expect(sv.text).not.toContain('{')
    const en = renderNotice(
      { ...notice, locale: 'en', kind: 'trial_ended' },
      'https://app.example.test',
    )
    expect(en.subject).toBe(
      'The trial for Preloved has ended – the store continues for free',
    )
    expect(en.text).not.toContain('{')
  })
  it('sends to every owner, records once per store and kind, and never retries a store without owners', async () => {
    const calls: Record<string, unknown>[] = []
    const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'due_plan_notices')
        return {
          data: [notice, { ...notice, kind: 'trial_ended', emails: [] }],
          error: null,
        }
      calls.push({ fn, ...args })
      return { data: true, error: null }
    })
    const transport = vi.fn(async (input: { to: string }) => ({
      status: input.to.startsWith('owner')
        ? ('sent' as const)
        : ('restricted' as const),
      providerMessageId: '',
    }))
    const result = await sendDueNotices(
      { rpc } as unknown as SupabaseClient,
      'https://app.example.test',
      {},
      transport,
    )
    expect(transport).toHaveBeenCalledTimes(2)
    expect(result).toEqual([
      { tenantId: tenant, kind: 'trial_week', delivery: 'sent' },
      { tenantId: tenant, kind: 'trial_ended', delivery: 'none' },
    ])
    expect(calls).toEqual([
      {
        fn: 'record_plan_notice',
        p_tenant: tenant,
        p_kind: 'trial_week',
        p_recipients: 2,
        p_delivery: 'sent',
      },
      {
        fn: 'record_plan_notice',
        p_tenant: tenant,
        p_kind: 'trial_ended',
        p_recipients: 0,
        p_delivery: 'none',
      },
    ])
  })
})

describe('hosted notices', () => {
  it.each([
    ['SE', '299 SEK'],
    ['NO', '299 NOK'],
    ['DK', '198 DKK'],
    ['FI', '26 EUR'],
    ['PL', '26 EUR'],
    ['AU', '31 USD'],
    ['US', '31 USD'],
  ])(
    'shows the fixed price for %s regardless of UI language',
    (country, price) => {
      for (const locale of ['sv', 'no', 'en', 'dk', 'fi', 'de', 'it', 'es']) {
        const result = renderNotice(
          {
            ...notice,
            locale,
            kind: 'trial_start',
            hosted: true,
            country,
            deadline: '2027-01-31T23:00:00Z',
          },
          'https://app.example.test',
        )
        expect(result.text).toContain(price)
        expect(result.text).toContain('/settings?tab=store#subscription')
        expect(result.text + result.subject).not.toContain('{')
        if (locale === 'sv') expect(result.text).toContain('2027-02-01')
      }
    },
  )
  it('asks for a missing country without assuming a price or a charge', () => {
    for (const kind of [
      'trial_start',
      'trial_week',
      'trial_tomorrow',
      'trial_ended',
    ] as const) {
      const msg = renderNotice(
        { ...notice, hosted: true, kind, country: null },
        'https://app.example.test',
      )
      expect(msg.text).toContain('Ange land')
      expect(msg.text).toContain('befintligt lager')
      expect(msg.text).not.toMatch(/299|USD|EUR|SEK/)
    }
  })
})

it('distinguishes a confirmed upcoming charge from an optional trial', () => {
  const r = renderNotice(
    { ...notice, kind: 'first_charge', country: 'FI', hosted: true },
    'https://app.example.test',
  )
  expect(r.subject).toContain('Första betalningen')
  expect(r.text).toContain('26 EUR')
  expect(r.text).toContain('Hantera prenumeration')
  expect(r.text).not.toContain('om du själv')
})
