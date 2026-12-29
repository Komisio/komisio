import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'

const review = z.object({
  name: z.string(),
  slug: z.string(),
  status: z.enum(['pending', 'unverified', 'unavailable']),
  eventId: z.string().regex(/^evt_[A-Za-z0-9_]{1,96}$/),
  live: z.boolean(),
  created: z.number().int().positive(),
})
export type VatReview = z.infer<typeof review>

/** Distinguish an unavailable review queue from zero open checks. */
export async function readVatReviews(client: SupabaseClient) {
  try {
    const { error, data } = await client.rpc('host_vat_reviews')
    if (error) return null
    return review.array().parse(data)
  } catch {
    return null
  }
}
