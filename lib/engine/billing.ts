import { z } from 'zod'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import {
  createCheckoutSession,
  createPortalSession,
  creditsPurchase,
  isCreditCheckout,
  mapStripeEvent,
  stripeConfigured,
  hostedCheckoutConfigured,
  stripeAutomaticTax,
  stripeCustomerRef,
  stripeVatCheck,
  taxSummary,
  type StripeEnvironment,
  type StripeEvent,
} from '../../extensions/stripe/api'
import { readPlanStatus } from './plans'
import { automationIdentity } from './automation'
import { supabaseEnv } from '../supabase/env'

// Billing through Stripe (plans slice 3). Owners start Checkout and open
// the portal under their own session; webhook outcomes are recorded by the
// billing actor, the deployment's automation identity registered by the
// operator, through record_billing_event.
async function requireOwner(client: SupabaseClient, tenantId: string) {
  const role = await client.rpc('tenant_role', { p_tenant: tenantId })
  if (role.error || role.data !== 'owner') throw new Error('FORBIDDEN')
}

export async function startCheckout(
  client: SupabaseClient,
  tenantInput: string,
  email: string,
  origin: string,
  env: StripeEnvironment,
  http?: typeof fetch,
  locale?: string,
) {
  const tenantId = z.uuid().parse(tenantInput)
  await requireOwner(client, tenantId)
  if (!stripeConfigured(env)) throw new Error('STRIPE_NOT_CONFIGURED')
  const status = await readPlanStatus(client, tenantId)
  if (!status?.billing || status.state === 'closed')
    throw new Error('BILLING_DISABLED')
  let customerId: string | null = null
  let hosted
  if (status.hosted) {
    if (!status.country) throw new Error('BILLING_COUNTRY_REQUIRED')
    if (!hostedCheckoutConfigured(env, status.country))
      throw new Error('STRIPE_NOT_CONFIGURED')
    const result = await client.rpc('reserve_hosted_checkout', {
      p_tenant: tenantId,
    })
    if (result.error) throw new Error(result.error.message)
    hosted = z
      .object({
        country: z.string(),
        nonce: z.uuid(),
        expires: z.number().int().positive(),
        trialEnd: z.number().int().positive().nullable(),
        customerId: z.string().nullable(),
      })
      .parse(result.data)
    if (hosted.country !== status.country) throw new Error('CHECKOUT_PENDING')
    customerId = hosted.customerId
  } else if (stripeAutomaticTax(env)) {
    const r = await client.rpc('billing_customer', { p_tenant: tenantId })
    if (r.error) throw new Error('FORBIDDEN')
    customerId =
      z.object({ customerId: z.string().nullable() }).nullable().parse(r.data)
        ?.customerId ?? null
  }
  const session = await createCheckoutSession(
    env,
    {
      tenantId,
      email,
      customerId,
      hosted,
      locale,
      successUrl: `${origin}/settings?billing=success`,
      cancelUrl: `${origin}/settings?billing=cancelled`,
      idempotencyKey: hosted
        ? 'checkout:' + tenantId + ':' + hosted.nonce
        : `checkout:${tenantId}:${Math.floor(Date.now() / 60000)}`,
    },
    http,
  )
  return { url: session.url }
}

export async function openPortal(
  client: SupabaseClient,
  tenantInput: string,
  origin: string,
  env: StripeEnvironment,
  http?: typeof fetch,
) {
  const tenantId = z.uuid().parse(tenantInput)
  await requireOwner(client, tenantId)
  const r = await client.rpc('billing_customer', { p_tenant: tenantId })
  if (r.error) throw new Error('FORBIDDEN')
  const customer = z
    .object({ customerId: z.string().nullable() })
    .nullable()
    .parse(r.data)
  if (!customer?.customerId) throw new Error('NO_CUSTOMER')
  const status = await readPlanStatus(client, tenantId)
  if (status?.hosted === undefined) throw new Error('STRIPE_NOT_CONFIGURED')
  const session = await createPortalSession(
    env,
    {
      customerId: customer.customerId,
      hosted: status.hosted,
      returnUrl: `${origin}/settings`,
      idempotencyKey: `portal:${tenantId}:${Math.floor(Date.now() / 60000)}`,
    },
    http,
  )
  return { url: session.url }
}

/** A client signed in as the billing actor; null when the identity is not configured. */
export async function billingActorClient(
  env: Record<string, string | undefined> = process.env,
) {
  const identity = automationIdentity(env)
  if (!identity) return null
  const { url, key } = supabaseEnv()
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const signIn = await client.auth.signInWithPassword(identity)
  if (signIn.error) throw new Error('BILLING_ACTOR_UNAVAILABLE')
  return client
}

/** Records one event's outcome; replay by event id is a no-op in the database. */
export async function applyStripeEvent(
  client: SupabaseClient,
  event: StripeEvent,
) {
  if (event.type.startsWith('customer.tax_id.')) {
    const check = stripeVatCheck(event)
    if (!check) return { replayed: false, matched: false }
    const result = await client.rpc('record_stripe_vat', check)
    if (result.error) throw new Error(result.error.message)
    return outcome.parse(result.data)
  }
  // A paused storefront still settles already opened sessions.
  if (isCreditCheckout(event)) {
    const purchase = creditsPurchase(event)
    if (!purchase) {
      if (
        event.data.object.metadata?.kind === 'ai_credits' &&
        event.data.object.payment_status === 'paid' &&
        event.type !== 'checkout.session.async_payment_failed'
      )
        throw new Error('INVALID_PAID_CREDIT_CHECKOUT')
      return { replayed: false, matched: false }
    }
    const stripeCustomer = stripeCustomerRef(event)
    const p = await client.rpc('record_ai_credit_purchase', {
      p_event_id: purchase.eventId,
      p_tenant: purchase.tenantId,
      p_amount_ore: purchase.amountOre,
      p_detail: {
        paymentStatus: 'paid',
        stripeCheckoutRef: purchase.checkoutRef,
        ...(stripeCustomer ? { stripeCustomerRef: stripeCustomer } : {}),
        status: event.data.object.status ?? null,
        ...taxSummary(event),
      },
    })
    if (p.error) throw new Error(p.error.message)
    const result = outcome.parse(p.data)
    if (!result.replayed && !result.matched)
      throw new Error('UNMATCHED_PAID_CREDIT_CHECKOUT')
    return result
  }
  const mapped = mapStripeEvent(event)
  const r = await client.rpc('record_billing_event', {
    p_event_id: mapped.eventId,
    p_type: mapped.type,
    p_tenant: mapped.tenantId,
    p_customer: mapped.customerId,
    p_subscription: mapped.subscriptionId,
    p_outcome: mapped.outcome,
    p_period_end: mapped.periodEnd,
    p_detail: {
      ...(event.created ? { created: event.created } : {}),
      ...(z.uuid().safeParse(event.data.object.metadata?.checkout_nonce).success
        ? { checkoutNonce: event.data.object.metadata?.checkout_nonce }
        : {}),
      ...(event.data.object.payment_status
        ? { paymentStatus: event.data.object.payment_status }
        : {}),
      status: event.data.object.status ?? null,
      ...taxSummary(event),
    },
  })
  if (r.error) throw new Error(r.error.message)
  return outcome.parse(r.data)
}
const outcome = z.object({
  replayed: z.boolean(),
  matched: z.boolean().optional(),
  state: z.string().optional(),
})

export const billingErrorCodes = [
  'FORBIDDEN',
  'STRIPE_NOT_CONFIGURED',
  'STRIPE_REQUEST_FAILED',
  'STRIPE_TAX_MISCONFIGURED',
  'STRIPE_CUSTOMER_ADDRESS_CONFLICT',
  'NO_CUSTOMER',
  'BILLING_DISABLED',
  'SUBSCRIPTION_EXISTS',
  'BILLING_COUNTRY_REQUIRED',
  'CHECKOUT_PENDING',
  'BILLING_ACTOR_UNAVAILABLE',
] as const
export function billingErrorCode(message: string) {
  return billingErrorCodes.find((c) => c === message) ?? 'REQUEST_FAILED'
}
