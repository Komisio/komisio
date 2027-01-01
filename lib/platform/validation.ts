import { z } from 'zod'
import { storeCurrencies } from './currencies'
import { roles } from './permissions'
import { locales } from '../i18n'
const tenantId = z.uuid()
export const commandSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    name: z.string().trim().min(1).max(100),
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    requestId: z.uuid(),
    currency: z.enum(storeCurrencies).optional(),
  }),
  z.object({ action: z.literal('select'), tenantId }),
  z.object({ action: z.literal('marketingConsent'), consented: z.boolean() }),
  z.object({
    action: z.literal('profile'),
    name: z.string().trim().max(100),
    locale: z.enum(locales),
  }),
  z.object({
    action: z.literal('rename'),
    tenantId,
    name: z.string().trim().min(1).max(100),
  }),
  z.object({
    action: z.literal('invite'),
    tenantId,
    email: z.email().max(254),
    role: z.enum(['admin', 'staff', 'readonly']),
    locale: z.enum(locales).optional(),
  }),
  z.object({ action: z.literal('revoke'), tenantId, invitationId: z.uuid() }),
  z.object({
    action: z.literal('member'),
    tenantId,
    userId: z.uuid(),
    role: z.enum(roles).nullable(),
  }),
  z.object({
    action: z.literal('accept'),
    token: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  // Chains: owner-only; the database rechecks ownership of every store.
  z.object({
    action: z.literal('chainCreate'),
    tenantId,
    chainId: z.uuid(),
    name: z.string().trim().min(1).max(100),
    tenantIds: z.array(z.uuid()).min(1).max(50),
  }),
  z.object({
    action: z.literal('chainJoin'),
    tenantId,
    chainId: z.uuid(),
    storeId: z.uuid(),
  }),
  z.object({ action: z.literal('chainLeave'), tenantId }),
])
export function safeNext(value: string | null | undefined): string {
  if (value === '/seller/activate' || value === '/update-password') return value
  if (value?.startsWith('/update-password?next=')) {
    const target = new URL(value, 'https://local.invalid').searchParams.get(
      'next',
    )
    if (!target || target.startsWith('/update-password')) return '/'
    return `/update-password?next=${encodeURIComponent(safeNext(target))}`
  }
  if (value === '/intake/sellers/registrations') return value
  if (value === '/account' || value === '/seller' || value === '/intake/open')
    return value
  // Exact same-application label destinations only; no arbitrary query or redirect.
  if (
    value &&
    /^\/intake\/open\?ref=(?:[KGH]-[1-9]\d{0,11}|I-[0-9A-F]{8})$/.test(value)
  )
    return value
  if (value && /^\/invite\/[a-f0-9]{64}$/.test(value)) return value
  if (value && /^\/review\/[a-f0-9]{64}$/.test(value)) return value
  if (value && /^\/join\/[a-f0-9]{64}$/.test(value)) return value
  // The connector consent page keeps its OAuth query through login and MFA.
  if (value && /^\/oauth\/authorize\?[A-Za-z0-9%._~=&+-]{1,4000}$/.test(value))
    return value
  return '/'
}
export function errorCode(message: string, code?: string) {
  if (message.includes('last owner')) return 'LAST_OWNER'
  for (const value of [
    'FORBIDDEN',
    'AUTH_REQUIRED',
    'INVITATION_INVALID',
    'ALREADY_MEMBER',
    'INVITE_DAILY_CAP',
    'INVALID_INPUT',
    'MEMBER_NOT_FOUND',
    'CHAIN_CONFLICT',
    'CHAIN_NOT_FOUND',
  ]) {
    if (message.includes(value)) return value
  }
  if (code === '23505') return 'SLUG_TAKEN'
  return 'REQUEST_FAILED'
}
