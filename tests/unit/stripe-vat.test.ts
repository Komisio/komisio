import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { stripeEvent } from '../../extensions/stripe/api'
import { applyStripeEvent } from '../../lib/engine/billing'
import { readVatReviews } from '../../lib/engine/vat-reviews'
import { promptForEuVat } from '../../lib/platform/hosted-prices'
import { storeCountries } from '../../lib/platform/countries'

const tenant = 'fa000000-0000-4000-8000-000000000910'
function incoming(change: string, extra: Record<string, unknown> = {}) {
  return stripeEvent.parse({
    id: 'evt_synthetic',
    type: 'customer.tax_id.' + change,
    created: 123,
    livemode: false,
    data: {
      object: {
        object: 'tax_id',
        id: 'txi_synthetic',
        customer: { id: 'cus_synthetic' },
        type: 'eu_vat',
        value: 'PRIVATE',
        metadata: {
          tenant_id: tenant,
          kind: 'ai_credits',
          amount_ore: '10000',
        },
        verification: {
          status: 'unverified',
          verified_name: 'PRIVATE',
          verified_address: 'PRIVATE',
        },
        ...extra,
      },
    },
  })
}
function actor() {
  const rpc = vi.fn(async () => ({
    error: null,
    data: { replayed: false, matched: true },
  }))
  return { rpc, client: { rpc } as unknown as SupabaseClient }
}
const digest = (s: string) => createHash('sha256').update(s).digest('hex')

describe('EU VAT verification', () => {
  it('uses the 26 other EU countries including Denmark, independently of currency or language', () => {
    expect(storeCountries.filter(promptForEuVat).sort()).toEqual(
      'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SI SK'.split(
        ' ',
      ),
    )
    for (const code of [
      undefined,
      null,
      '',
      'SE',
      'NO',
      'GB',
      'CH',
      'AU',
      'XX',
    ])
      expect(promptForEuVat(code)).toBe(false)
  })
  it('sends only allowlisted verification facts, ignoring customer-provided store references', async () => {
    const { client, rpc } = actor()
    await applyStripeEvent(client, incoming('updated'))
    expect(rpc).toHaveBeenCalledExactlyOnceWith('record_stripe_vat', {
      p_event_id: 'evt_synthetic',
      p_change: 'updated',
      p_created: 123,
      p_live: false,
      p_customer_ref: digest('cus_synthetic'),
      p_tax_ref: digest('txi_synthetic'),
      p_status: 'unverified',
    })
  })
  it.each([
    ['created', 'pending', 'pending'],
    ['updated', 'verified', 'verified'],
    ['updated', 'unavailable', 'unavailable'],
    ['updated', 'unexpected', 'unavailable'],
    ['deleted', 'unverified', 'deleted'],
  ])('handles %s with %s', async (change, status, expected) => {
    const { client, rpc } = actor()
    await applyStripeEvent(
      client,
      incoming(change, { customer: 'cus_synthetic', verification: { status } }),
    )
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      'record_stripe_vat',
      expect.objectContaining({ p_status: expected }),
    )
  })
  it('ignores other ID types and fails closed on malformed EU references', async () => {
    const { client, rpc } = actor()
    await applyStripeEvent(client, incoming('updated', { type: 'gb_vat' }))
    await applyStripeEvent(client, incoming('other'))
    await expect(
      applyStripeEvent(client, incoming('updated', { customer: null })),
    ).rejects.toThrow('INVALID_TAX_ID_EVENT')
    expect(rpc).not.toHaveBeenCalled()
  })
  it('ties a paid pack to its separate Stripe customer without saving raw identifiers', async () => {
    const { client, rpc } = actor()
    await applyStripeEvent(
      client,
      stripeEvent.parse({
        id: 'evt_pack',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_pack3',
            amount_subtotal: 10000,
            currency: 'sek',
            status: 'complete',
            client_reference_id: tenant,
            mode: 'payment',
            customer: 'cus_synthetic',
            payment_status: 'paid',
            metadata: {
              payment_currency: 'SEK',
              payment_amount_minor: '10000',
              kind: 'ai_credits',
              tenant_id: tenant,
              amount_ore: '10000',
            },
            customer_details: {
              tax_ids: [{ type: 'eu_vat', value: 'PRIVATE' }],
            },
          },
        },
      }),
    )
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      'record_ai_credit_purchase',
      expect.objectContaining({
        p_detail: expect.objectContaining({
          stripeCustomerRef: digest('cus_synthetic'),
        }),
      }),
    )
    expect(JSON.stringify(rpc.mock.calls)).not.toMatch(/PRIVATE|cus_synthetic/)
  })
  it('distinguishes no unresolved checks from a failed or malformed admin response', async () => {
    for (const data of [null, [{ eventId: 'https://example.test' }], []]) {
      const client = {
        rpc: async () => ({ data, error: null }),
      } as unknown as SupabaseClient
      expect(await readVatReviews(client)).toEqual(
        data?.length === 0 ? [] : null,
      )
    }
  })
})
