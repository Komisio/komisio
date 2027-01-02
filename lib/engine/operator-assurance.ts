import type { SupabaseClient } from '@supabase/supabase-js'

// The database independently enforces the policy. This switch enables the
// application response after the database and supported clients are ready.
export async function operatorAssuranceBlocked(client: SupabaseClient) {
  if (process.env.KOMISIO_OPERATOR_ASSURANCE !== 'true') return false
  const { data, error } = await client.rpc('operator_assurance_blocked')
  if (error || typeof data !== 'boolean')
    throw new Error('Assurance check unavailable')
  return data
}
