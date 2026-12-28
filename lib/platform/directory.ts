import { createClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { supabaseEnv } from '@/lib/supabase/env'

const slug = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .max(120)
const country = z
  .string()
  .regex(/^[a-zA-Z]{2}$/)
  .transform((s) => s.toUpperCase())
export const directoryQuery = z
  .strictObject({
    country: country.optional(),
    slug: slug.optional(),
    q: z.string().trim().max(80).default(''),
    page: z.coerce.number().int().min(1).max(4167).default(1),
    scan: z.literal('1').optional(),
  })
  .refine((value) => !value.slug || !!value.country)
const store = z.object({
  id: z.uuid(),
  name: z.string(),
  country,
  slug,
  city: z.string(),
  address: z.string(),
  currency: z.string(),
  content_language: z.string(),
  time_zone: z.string(),
  source_url: z.url({ protocol: /^https$/ }),
  scan_enabled: z.boolean(),
})
export type DirectoryStore = z.infer<typeof store>
export function storePath(s: Pick<DirectoryStore, 'country' | 'slug'>) {
  return '/stores/' + s.country.toLowerCase() + '/' + s.slug
}
export async function listStores(input: z.infer<typeof directoryQuery>) {
  const { url, key } = supabaseEnv()
  const client = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
  const { data, error } = await client.rpc('directory_stores', {
    p_country: input.country ?? null,
    p_query: input.q,
    p_slug: input.slug ?? null,
    p_offset: (input.page - 1) * 24,
    p_scan_only: input.scan === '1',
  })
  if (error) throw Error('DIRECTORY_UNAVAILABLE')
  const rows = z.array(store).parse(data)
  return {
    stores: rows.slice(0, 24).map((s) => ({ ...s, path: storePath(s) })),
    next: rows.length > 24 && input.page < 4167 ? input.page + 1 : null,
  }
}
