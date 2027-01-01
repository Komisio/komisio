import type { SupabaseClient } from '@supabase/supabase-js'
import { storefrontCommand, storefrontState } from './storefront-types'

export async function readStorefront(
  client: SupabaseClient,
  tenantId: string,
  itemId: string,
) {
  const { data, error } = await client.rpc('storefront_draft', {
    p_tenant: tenantId,
    p_item: itemId,
  })
  if (error || data == null) return null
  // An incompatible optional draft must not prevent access to the item.
  const parsed = storefrontState.safeParse(data)
  return parsed.success ? parsed.data : null
}

export async function saveStorefront(client: SupabaseClient, input: unknown) {
  const c = storefrontCommand.parse(input)
  const { data, error } = await client.rpc('save_storefront_draft', {
    p_tenant: c.tenantId,
    p_item: c.itemId,
    p_request: c.requestId,
    p_expected: c.expected,
    p_gallery: c.gallery,
    p_activation: c.activation,
    p_changes: c.changes,
  })
  if (error || data !== c.expected + 1) {
    if (
      error &&
      [
        'STOREFRONT_CHANGED',
        'INVALID_INPUT',
        'REQUEST_CONFLICT',
        'FORBIDDEN',
      ].includes(error.message)
    )
      throw new Error(error.message)
    throw new Error('STOREFRONT_UNCONFIRMED')
  }
  return { requestId: c.requestId, version: data }
}
