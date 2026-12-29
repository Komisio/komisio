import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, it, expect, vi } from 'vitest'
import {
  createCreditsCheckoutSession,
  creditsPurchase,
  stripeEvent,
  stripeCreditsConfigured,
  hostedCheckoutConfigured,
} from '../../extensions/stripe/api'
import { portalFixture as policy } from '../helpers/stripe-portal'
import { applyStripeEvent, openPortal } from '../../lib/engine/billing'

const tenant = '0b6c4f1e-2c2e-4b5e-9a1f-1234567890ab'
const base = {
  STRIPE_SECRET_KEY: 'sk_test_synthetic00000000',
  STRIPE_WEBHOOK_SECRET: 'whsec_synthetic000000',
  STRIPE_PRICE_ID: 'price_synthetic12345',
  STRIPE_CREDITS_PRICE_ID: 'price_synthetic67890',
  KOMISIO_STRIPE_AUTOMATIC_TAX: 'true',
  STRIPE_PORTAL_CONFIGURATION_ID: policy.id,
}
const metadata = {
  tenant_id: tenant,
  kind: 'ai_credits',
  payment_currency: 'SEK',
  payment_amount_minor: '10000',
  amount_ore: '10000',
}
const checkout = (type: string, patch: Record<string, unknown> = {}) =>
  stripeEvent.parse({
    id: 'evt_' + type,
    type: 'checkout.session.' + type,
    livemode: false,
    data: {
      object: {
        id: 'cs_test_credit1',
        mode: 'payment',
        status: 'complete',
        payment_status: 'paid',
        client_reference_id: tenant,
        amount_subtotal: 10000,
        amount_total: 12500,
        total_details: { amount_tax: 2500 },
        currency: 'sek',
        metadata,
        ...patch,
      },
    },
  })
describe('credit purchase rollout and settlement', () => {
  it.each([undefined, 'false', '1', 'TRUE'])(
    'blocks new packs when the switch is %s without blocking subscriptions',
    async (flag) => {
      const env = { ...base, KOMISIO_STRIPE_CREDIT_PURCHASES: flag }
      const http = vi.fn()
      expect(hostedCheckoutConfigured(env, 'SE')).toBe(true)
      expect(stripeCreditsConfigured(env)).toBe(false)
      await expect(
        createCreditsCheckoutSession(
          env,
          {
            tenantId: tenant,
            email: 'owner@example.test',
            amountOre: 10000,
            successUrl: 'https://app.test/s',
            cancelUrl: 'https://app.test/c',
            idempotencyKey: 'qa',
          },
          http,
        ),
      ).rejects.toThrow('STRIPE_NOT_CONFIGURED')
      expect(http).not.toHaveBeenCalled()
    },
  )
  it('requires a working webhook configuration and production mode with tax', () => {
    const env = { ...base, KOMISIO_STRIPE_CREDIT_PURCHASES: 'true' }
    expect(stripeCreditsConfigured({ ...env, STRIPE_WEBHOOK_SECRET: '' })).toBe(
      false,
    )
    const prod = { ...env, KOMISIO_ENVIRONMENT: 'production' }
    expect(stripeCreditsConfigured(prod)).toBe(false)
    const live = { ...prod, STRIPE_SECRET_KEY: 'rk_live_synthetic00000000' }
    expect(stripeCreditsConfigured(live)).toBe(true)
    expect(
      stripeCreditsConfigured({ ...live, KOMISIO_STRIPE_AUTOMATIC_TAX: '' }),
    ).toBe(false)
  })
  it('keeps unpaid, failed and unrelated sessions out of both ledgers', async () => {
    const rpc = vi.fn()
    for (const e of [
      checkout('completed', { payment_status: 'unpaid' }),
      checkout('completed', { payment_status: 'no_payment_required' }),
      checkout('async_payment_failed'),
      checkout('async_payment_succeeded', { payment_status: 'unpaid' }),
      checkout('completed', { metadata: {} }),
    ]) {
      await expect(
        applyStripeEvent({ rpc } as unknown as SupabaseClient, e),
      ).resolves.toMatchObject({ matched: false })
    }
    expect(rpc).not.toHaveBeenCalled()
  })
  it('settles a delayed payment with tax and the same opaque reference as immediate payment', async () => {
    const paid = checkout('async_payment_succeeded')
    const ref = creditsPurchase(checkout('completed'))?.checkoutRef
    expect(ref).toMatch(/^[a-f0-9]{64}$/)
    expect(creditsPurchase(paid)?.checkoutRef).toBe(ref)
    expect(
      creditsPurchase(checkout('completed', { id: 'cs_test_another' }))
        ?.checkoutRef,
    ).not.toBe(ref)
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: { replayed: true } })
      .mockResolvedValueOnce({ data: { matched: false, replayed: false } })
    const client = { rpc } as unknown as SupabaseClient
    await expect(applyStripeEvent(client, paid)).resolves.toEqual({
      replayed: true,
    })
    expect(rpc).toHaveBeenCalledWith(
      'record_ai_credit_purchase',
      expect.objectContaining({
        p_amount_ore: 10000,
        p_detail: expect.objectContaining({
          stripeCheckoutRef: ref,
          paymentStatus: 'paid',
          taxMinor: 2500,
          totalMinor: 12500,
        }),
      }),
    )
    await expect(applyStripeEvent(client, paid)).rejects.toThrow(
      'UNMATCHED_PAID_CREDIT_CHECKOUT',
    )
  })
  it.each([
    { id: 'cs_live_mismatch' },
    { status: 'open' },
    { currency: 'eur' },
    { amount_subtotal: 9999 },
    { client_reference_id: null },
    { metadata: { ...metadata, amount_ore: '20000' } },
    { metadata: { ...metadata, payment_amount_minor: '9999' } },
    { metadata: { ...metadata, payment_currency: 'GBP' } },
  ])(
    'retries malformed paid receipts without granting credits (%#)',
    async (patch) => {
      const rpc = vi.fn()
      await expect(
        applyStripeEvent(
          { rpc } as unknown as SupabaseClient,
          checkout('completed', patch),
        ),
      ).rejects.toThrow('INVALID_PAID_CREDIT_CHECKOUT')
      expect(rpc).not.toHaveBeenCalled()
    },
  )
})

function owner(hosted: boolean | null = true, role = 'owner') {
  const rpc = vi.fn(async (fn: string) => ({
    data:
      fn === 'tenant_role'
        ? role
        : fn === 'billing_customer'
          ? { customerId: 'cus_owner' }
          : {
              billing: true,
              state: 'trial',
              writable: true,
              hosted: hosted ?? undefined,
            },
  }))
  return { rpc } as unknown as SupabaseClient
}
const session = {
  id: 'bps_demo',
  url: 'https://billing.stripe.com/p/session/demo',
  customer: 'cus_owner',
  configuration: policy.id,
}
const origin = 'https://app.test'
describe('store portal', () => {
  it('opens the dedicated portal for the owner and the stored customer', async () => {
    const http = vi
      .fn()
      .mockResolvedValueOnce(Response.json(policy))
      .mockResolvedValueOnce(Response.json(session))
    await expect(
      openPortal(owner(), tenant, origin, base, http),
    ).resolves.toEqual({ url: session.url })
    expect(http.mock.calls[0][0]).toBe(
      'https://api.stripe.com/v1/billing_portal/configurations/' + policy.id,
    )
    expect(
      Object.fromEntries(new URLSearchParams(http.mock.calls[1][1].body)),
    ).toEqual({
      configuration: policy.id,
      customer: 'cus_owner',
      return_url: origin + '/settings',
    })
  })
  it('never sends staff, unknown hosting mode, or hosted stores without a dedicated portal to the default', async () => {
    const http = vi.fn()
    const env = { ...base, STRIPE_PORTAL_CONFIGURATION_ID: '' }
    expect(hostedCheckoutConfigured(env, 'SE')).toBe(false)
    await expect(
      openPortal(owner(true, 'staff'), tenant, origin, base, http),
    ).rejects.toThrow('FORBIDDEN')
    for (const hosted of [true, null])
      await expect(
        openPortal(owner(hosted), tenant, origin, env, http),
      ).rejects.toThrow('STRIPE_NOT_CONFIGURED')
    expect(http).not.toHaveBeenCalled()
  })
  it('allows self-hosters to retain their existing account portal', async () => {
    const http = vi.fn().mockResolvedValueOnce(Response.json(session))
    await openPortal(
      owner(false),
      tenant,
      origin,
      { ...base, STRIPE_PORTAL_CONFIGURATION_ID: '' },
      http,
    )
    expect(http).toHaveBeenCalledTimes(1)
    expect(
      new URLSearchParams(http.mock.calls[0][1].body).has('configuration'),
    ).toBe(false)
  })
  it.each([
    { is_default: true },
    { active: false },
    { livemode: true },
    { metadata: {} },
    { login_page: { enabled: true } },
    ...[
      { subscription_update: { enabled: true } },
      { subscription_pause: { enabled: true } },
      {
        subscription_cancel: {
          ...policy.features.subscription_cancel,
          mode: 'immediately',
        },
      },
      { invoice_history: { enabled: false } },
      {
        customer_update: {
          enabled: true,
          allowed_updates: ['email', 'address'],
        },
      },
    ].map((patch) => ({ features: { ...policy.features, ...patch } })),
  ])('rejects portal configuration drift (%#)', async (patch) => {
    const http = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...policy, ...patch }))
    await expect(
      openPortal(owner(), tenant, origin, base, http),
    ).rejects.toThrow('STRIPE_NOT_CONFIGURED')
    expect(http).toHaveBeenCalledTimes(1)
  })
  it.each([{ customer: 'cus_another' }, { configuration: 'bpc_another' }])(
    'checks the returned session (%#)',
    async (patch) => {
      const http = vi
        .fn()
        .mockResolvedValueOnce(Response.json(policy))
        .mockResolvedValueOnce(Response.json({ ...session, ...patch }))
      await expect(
        openPortal(owner(), tenant, origin, base, http),
      ).rejects.toThrow('STRIPE_REQUEST_FAILED')
    },
  )
})
