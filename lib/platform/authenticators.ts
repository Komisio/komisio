import type { User } from '@supabase/supabase-js'

export function authenticators(user: Pick<User, 'factors'>) {
  return (user.factors ?? [])
    .filter(
      (factor) => factor.factor_type === 'totp' && factor.status === 'verified',
    )
    .sort(
      (a, b) =>
        a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    )
    .map(({ id }) => id)
}

export function mayEnroll(
  current: string[],
  expected: string[],
  allowBackup: boolean,
  assurance: string | undefined | null,
) {
  if (current.length !== expected.length) return false
  if (!current.length) return assurance === 'aal1' || assurance === 'aal2'
  return (
    allowBackup &&
    current.length === 1 &&
    current[0] === expected[0] &&
    assurance === 'aal2'
  )
}

// Pending enrollments expire at the provider. Never remove another device on a retry.
export function nextAuthenticatorName(user: Pick<User, 'factors'>) {
  const names = new Set(user.factors?.map((f) => f.friendly_name))
  let name = 'Komisio'
  for (let i = 2; names.has(name); i++) name = 'Komisio ' + i
  return name
}
