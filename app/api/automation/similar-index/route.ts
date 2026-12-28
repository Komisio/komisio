import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { guestPhotoClient } from '@/lib/platform/guest-photo-client'
import { sharedSearchKey } from '@/lib/assistance/hosted-spend'
import { embedItems, itemText } from '@/lib/assistance/item-embeddings'
import { similarEnabled } from '@/lib/engine/similar-items'

export const maxDuration = 60
const page = z.array(z.strictObject({ id: z.uuid(), text: itemText })).max(24)
function reply(body: object, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || secret.length < 16) return reply({}, 404)
  const expected = Buffer.from('Bearer ' + secret),
    provided = Buffer.from(request.headers.get('authorization') ?? '')
  if (
    provided.length !== expected.length ||
    !timingSafeEqual(provided, expected)
  )
    return reply({}, 401)
  const key = sharedSearchKey()
  const tenants = [
    ...new Set(
      (process.env.KOMISIO_SIMILAR_TENANTS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((t) => similarEnabled(t)),
    ),
  ]
  if (!key || !tenants.length || process.env.KOMISIO_INTAKE_ENABLED !== 'true')
    return reply({ disabled: true })
  const stop = Date.now() + 40000
  let indexed = 0,
    batches = 0
  try {
    const client = guestPhotoClient()
    // Round-robin within one invocation. A database lease prevents duplicate
    // work across overlapping calls. Stop on the first failure.
    while (tenants.length && batches < 24 && Date.now() < stop) {
      const tenant = tenants.shift()!
      const { data, error } = await client.rpc('host_ai_vector_batch', {
        p_tenant: tenant,
      })
      if (error) throw Error()
      const jobs = page.parse(data)
      if (!jobs.length) continue
      const { vectors } = await embedItems(
        jobs.map((j) => j.text),
        key,
        AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
      )
      const saved = await client.rpc('host_ai_save_vectors', {
        p_tenant: tenant,
        p_rows: jobs.map((j, i) => ({
          id: j.id,
          doc: j.text,
          vec: JSON.stringify(vectors[i]),
        })),
      })
      if (saved.error || !Number.isInteger(saved.data)) throw Error()
      indexed += saved.data
      batches++
      if (jobs.length === 24) tenants.push(tenant)
    }
    return reply({ indexed, batches })
  } catch {
    return reply({ error: 'INDEX_UNAVAILABLE', indexed, batches }, 503)
  }
}
