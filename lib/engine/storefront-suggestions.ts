import type { SupabaseClient } from '@supabase/supabase-js'
import { guestPhotoServerKey } from '../platform/guest-photo-client'
import { readStorefront } from './storefront'
import {
  factValue,
  type SuggestionCommand,
} from './storefront-suggestion-types'

export async function suggestionSource(
  client: SupabaseClient,
  c: SuggestionCommand,
) {
  const state = await readStorefront(client, c.tenantId, c.itemId)
  if (!state?.suggestions) throw new Error('ASSISTANCE_DISABLED')
  const s = c.selection
  if (
    s.activation !== state.activation ||
    s.expected !== state.version ||
    s.gallery !== state.galleryRevision ||
    s.photoIds.some((id) => !state.photoIds.includes(id)) ||
    s.facts.some((key) => !factValue(state, s.language, key))
  )
    throw new Error('STOREFRONT_CHANGED')
  return state
}

export async function suggestionRequest(
  client: SupabaseClient,
  c: SuggestionCommand,
  model: string,
  revision: string | null,
  check: boolean,
) {
  const { data, error } = await client
    .rpc('storefront_suggestion_request', {
      p_request: c.requestId,
      p_tenant: c.tenantId,
      p_item: c.itemId,
      p_selection: c.selection,
      p_model: model,
      p_own: revision !== null,
      p_revision: revision,
      p_check: check,
    })
    .setHeader('x-komisio-seller-ai', guestPhotoServerKey())
  if (error) throw new Error(error.message)
  if (data !== true) throw new Error('ASSISTANCE_ALREADY_ATTEMPTED')
}

export async function finishSuggestion(
  client: SupabaseClient,
  c: SuggestionCommand,
  success: boolean,
  usage: { input_tokens: number; output_tokens: number },
) {
  const { data, error } = await client
    .rpc('storefront_suggestion_finish', {
      p_tenant: c.tenantId,
      p_request: c.requestId,
      p_success: success,
      p_input: usage.input_tokens,
      p_output: usage.output_tokens,
    })
    .setHeader('x-komisio-seller-ai', guestPhotoServerKey())
  if (error || data !== true) throw new Error('ASSISTANCE_UNCONFIRMED')
}
