import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'

const n = z.number().int().nonnegative()
const daily = z.object({
  day: z.iso.date(),
  account: z.string().regex(/^[0-9a-f]{12}$/),
  purpose: z.enum(['wardrobe', 'private', 'public']),
  model: z.string(),
  calls: n,
  completed: n,
  images: n,
  input: n,
  cached: n,
  unknown: n,
  output: n,
  list: n,
  saved: n,
})
export type ScanDay = z.infer<typeof daily>

export async function readScanUsage(client: SupabaseClient) {
  try {
    const { error, data } = await client.rpc('host_scan_usage')
    if (error) return null
    return daily.array().parse(data)
  } catch {
    return null
  }
}
