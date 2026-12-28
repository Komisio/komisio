import { z } from 'zod'
import { createClient } from '@supabase/supabase-js'
import { supabaseEnv } from '@/lib/supabase/env'

const query = z
  .strictObject({
    country: z
      .string()
      .regex(/^[a-zA-Z]{2}$/)
      .optional(),
    slug: z
      .string()
      .max(120)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .optional(),
    q: z.string().trim().max(80).default(''),
    id: z.uuid().optional(),
    image: z.literal('1').optional(),
  })
  .refine((v) => (!v.slug || v.country) && (!v.image || v.id))
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
}
export async function GET(request: Request) {
  const parsed = query.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  )
  if (!parsed.success)
    return Response.json({ error: 'INVALID_QUERY' }, { status: 400, headers })
  const { country, slug, q, id, image } = parsed.data
  try {
    const { url, key } = supabaseEnv()
    // Public reads never receive the caller's cookies, bearer or server capability.
    const client = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    })
    const { data, error } = await client.rpc('public_finds', {
      p_country: country?.toUpperCase() ?? null,
      p_slug: slug ?? null,
      p_query: q,
      p_id: id ?? null,
      p_image: !!image,
    })
    if (error || !Array.isArray(data)) throw Error()
    if (image) {
      if (!data[0]?.preview) return new Response(null, { status: 404, headers })
      return new Response(
        new Uint8Array(Buffer.from(data[0].preview, 'base64')),
        { headers: { ...headers, 'Content-Type': 'image/webp' } },
      )
    }
    return Response.json(
      {
        finds: data.map(
          ({
            id,
            observed_at,
            currency,
            content_language,
            item,
            country,
            slug,
            store_name,
            city,
          }) => ({
            id,
            observed_at,
            currency,
            content_language,
            item,
            country,
            slug,
            store_name,
            city,
          }),
        ),
      },
      { headers },
    )
  } catch {
    return Response.json({ error: 'UNAVAILABLE' }, { status: 503, headers })
  }
}
