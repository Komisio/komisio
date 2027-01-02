import { redirect } from 'next/navigation'
import { cache } from 'react'
import { requestLocale } from './request-locale'
import { serverClient } from '@/lib/supabase/server'
import { readMySellerAccounts } from '@/lib/engine/seller-portal'
import { readMyRegistrations } from '@/lib/engine/seller-registration'
import type { Tenant } from './types'
import type { Role } from './permissions'
import { operatorAssuranceBlocked } from '@/lib/engine/operator-assurance'
import { readHostSupport } from '@/lib/engine/host-support'
export async function platformContext() {
  const client = await serverClient()
  const {
    data: { user },
  } = await client.auth.getUser()
  if (!user) return null
  const { data: assurance } =
    await client.auth.mfa.getAuthenticatorAssuranceLevel()
  const mfaRequired =
    (assurance?.nextLevel === 'aal2' && assurance.currentLevel !== 'aal2') ||
    (await operatorAssuranceBlocked(client))
  const [memberships, profile, support] = await Promise.all([
    client
      .from('tenant_members')
      .select('tenant_id,role,tenants(id,name,slug)')
      .eq('user_id', user.id),
    client
      .from('user_profiles')
      .select('display_name,locale,active_tenant_id')
      .eq('user_id', user.id)
      .maybeSingle(),
    readHostSupport(client),
  ])
  if (memberships.error || profile.error) {
    console.error('Platform context query failed', {
      membership: memberships.error?.message,
      profile: profile.error?.message,
    })
    throw new Error('Unable to load platform context')
  }
  const tenants: Tenant[] = (memberships.data ?? []).flatMap((row) => {
    const tenant = Array.isArray(row.tenants) ? row.tenants[0] : row.tenants
    return tenant ? [{ ...tenant, role: row.role as Role }] : []
  })
  const active =
    support?.tenant ??
    tenants.find((t) => t.id === profile.data?.active_tenant_id) ??
    tenants[0] ??
    null
  return {
    client,
    user,
    tenants: support ? [support.tenant] : tenants,
    active,
    support,
    mfaRequired,
    profile: profile.data,
    locale: await requestLocale(profile.data?.locale),
  }
}
// Share one snapshot only within a server render. API handlers keep the raw
// reader above; React invalidates this memoization for every server request.
export const renderPlatformContext = cache(async () => {
  const context = await platformContext()
  if (context && !context.user.email_confirmed_at) redirect('/confirm-email')
  if (context?.user.app_metadata.komisio_password_recovery_pending === true)
    redirect('/update-password')
  if (context?.support && !context.support.available) redirect('/support')
  return context
})

export const hasSellerAccount = cache(
  async (context: NonNullable<Awaited<ReturnType<typeof platformContext>>>) => {
    if (
      !context.user.email_confirmed_at ||
      context.mfaRequired ||
      process.env.KOMISIO_INTAKE_ENABLED !== 'true'
    )
      return false
    return (await readMySellerAccounts(context.client)).length > 0
  },
)

// Routing only. Seller access remains enforced by the engine's identity checks.
export const isSellerOnly = cache(
  async (context: NonNullable<Awaited<ReturnType<typeof platformContext>>>) => {
    if (
      context.active ||
      !context.user.email_confirmed_at ||
      context.mfaRequired ||
      process.env.KOMISIO_INTAKE_ENABLED !== 'true'
    )
      return false
    return (
      (await hasSellerAccount(context)) ||
      (await readMyRegistrations(context.client)).length > 0
    )
  },
)

export async function requirePlatform(tenantRequired = true) {
  const context = await renderPlatformContext()
  if (!context) redirect('/login')
  if (context.mfaRequired) redirect('/mfa')
  if (tenantRequired && !context.active)
    redirect((await isSellerOnly(context)) ? '/seller' : '/onboarding')
  return context
}
