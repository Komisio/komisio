import {
  lookup,
  destination,
  prepareFind,
  VisitError,
} from '@/lib/assistance/finds'
import { z } from 'zod'
import { boundedJson } from '@/lib/http/bounded-json'
import {
  mobileScanClient,
  MobileRequestError,
} from '@/lib/platform/mobile-seller'
import {
  type ScanUsage,
  scanInput,
  scanImages,
  scanWithOpenAI,
  model,
} from '@/lib/assistance/scan-pilot'

export const maxDuration = 60
const headers = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
}
function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers })
}
function visitFailure(error: unknown) {
  return error instanceof VisitError
    ? fail(422, error.code)
    : fail(503, 'DIRECTORY_UNAVAILABLE')
}
let busy = false
let next = 0
export async function POST(request: Request) {
  const env = process.env
  const pilot = z.uuid().safeParse(env.KOMISIO_SCAN_USER_ID?.trim())
  const key = env.KOMISIO_RECEPTION_AI_KEY?.trim()
  if (!pilot.success || env.KOMISIO_MOBILE_API_ENABLED !== 'true')
    return fail(404, 'SCAN_DISABLED')
  if (request.headers.has('origin')) return fail(403, 'FORBIDDEN')
  let client
  try {
    client = await mobileScanClient(request, pilot.data)
  } catch (e) {
    return e instanceof MobileRequestError
      ? fail(e.status, e.code)
      : fail(503, 'AUTH_UNAVAILABLE')
  }
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim() !==
    'application/json'
  )
    return fail(415, 'INVALID_INPUT')
  const raw = await boundedJson(request, 2100000).catch(() => null)
  const management = z
    .discriminatedUnion('action', [
      z.strictObject({
        action: z.literal('shared'),
        storeId: z.uuid(),
        page: z.number().int().min(1).max(10000),
      }),
      z.strictObject({
        action: z.literal('withdraw'),
        storeId: z.uuid(),
        id: z.uuid(),
      }),
    ])
    .safeParse(raw)
  if (management.success) {
    const command = management.data
    if (command.action === 'withdraw') {
      const { data, error } = await client.rpc('withdraw_my_find', {
        p_store: command.storeId,
        p_id: command.id,
      })
      if (error || data !== true) return fail(403, 'FINDS_UNAVAILABLE')
      return Response.json({ withdrawn: true }, { headers })
    }
    const { data, error } = await client.rpc('my_shared_finds', {
      p_store: command.storeId,
      p_offset: (command.page - 1) * 24,
    })
    if (error || !Array.isArray(data)) return fail(403, 'FINDS_UNAVAILABLE')
    return Response.json(
      { finds: data.slice(0, 24), more: data.length > 24 },
      { headers },
    )
  }
  if (!key || env.KOMISIO_RECEPTION_AI_PROVIDER !== 'openai')
    return fail(404, 'SCAN_DISABLED')
  if (z.strictObject({ action: z.literal('status') }).safeParse(raw).success)
    return Response.json({ model }, { headers })
  const publicScan = env.KOMISIO_PUBLIC_SCAN_ENABLED === 'true'
  const eligible = z
    .strictObject({ action: z.literal('eligibility'), storeId: z.uuid() })
    .safeParse(raw)
  if (eligible.success) {
    if (!publicScan) return Response.json({ eligible: false }, { headers })
    const { data, error } = await client
      .rpc('finds_public_store', { p_store: eligible.data.storeId })
      .maybeSingle()
    return Response.json({ eligible: !error && !!data }, { headers })
  }
  const visit = z
    .strictObject({ action: z.literal('visit'), find: destination })
    .safeParse(raw)
  if (visit.success && visit.data.find.consent === 'public-preview-v1') {
    if (!publicScan) return fail(422, 'PUBLIC_SCAN_PAUSED')
    const valid = await prepareFind(client, visit.data.find).catch(visitFailure)
    if (valid instanceof Response) return valid
    return valid
      ? Response.json({ nearby: true }, { headers })
      : fail(422, 'VISIT_REQUIRED')
  }
  const search = lookup.safeParse(raw)
  if (search.success) {
    const { storeId, q, id } = search.data
    const { data, error } = await client.rpc('recent_finds', {
      p_store: storeId,
      p_query: q,
      p_id: id ?? null,
    })
    if (error) return fail(403, 'FINDS_UNAVAILABLE')
    return Response.json({ finds: data }, { headers })
  }
  const command = scanInput
    .extend({ find: destination.optional() })
    .safeParse(raw)
  if (!command.success) return fail(400, 'INVALID_INPUT')
  const publish = command.data.find?.consent === 'public-preview-v1'
  if (publish && !publicScan) return fail(422, 'PUBLIC_SCAN_PAUSED')
  if (busy || Date.now() < next) return fail(429, 'SCAN_BUSY')
  let metered: ScanUsage | undefined
  let completed = false
  busy = true
  next = Date.now() + 1500
  try {
    const save = command.data.find
      ? await prepareFind(client, command.data.find).catch(visitFailure)
      : null
    if (save instanceof Response) return save
    if (command.data.find && !save)
      return publish
        ? fail(422, 'VISIT_REQUIRED')
        : fail(403, 'FINDS_UNAVAILABLE')
    const images = await scanImages(command.data).catch(() => null)
    if (!images) return fail(400, 'INVALID_IMAGE')
    const result = await scanWithOpenAI(
      key,
      images,
      AbortSignal.any([request.signal, AbortSignal.timeout(45000)]),
      fetch,
      publish,
      (usage) => {
        metered = usage
      },
    )
    let publicId: string | null = null
    if (save) {
      try {
        const frame = publish ? images[(result.overview ?? 0) - 1] : images[0]
        if (!frame) return fail(409, 'NO_PUBLIC_PHOTO')
        publicId = await save(command.data.id, result.item, frame)
      } catch {
        return fail(503, 'FIND_NOT_SAVED')
      }
    }
    completed = true
    return Response.json(
      {
        id: command.data.id,
        ...result,
        ...(save ? { saved: true } : {}),
        ...(publicId ? { publicId } : {}),
      },
      { headers },
    )
  } catch {
    return fail(502, 'ANALYSIS_FAILED')
  } finally {
    busy = false
    if (metered) {
      const u = metered
      try {
        const { error } = await client
          .rpc('record_scan_usage', {
            p_purpose: command.data.find
              ? command.data.find.consent === 'public-preview-v1'
                ? 'public'
                : 'private'
              : 'wardrobe',
            p_model: model,
            p_images: u.images,
            p_input: u.input,
            p_cached: u.cached,
            p_output: u.output,
            p_list: Math.round(u.listUsd * 1e9),
            p_saved: Math.round(u.savedUsd * 1e9),
            p_completed: completed,
          })
          .abortSignal(AbortSignal.timeout(2000))
        if (error) console.warn('SCAN_USAGE_UNAVAILABLE')
      } catch {
        console.warn('SCAN_USAGE_UNAVAILABLE')
      }
    }
  }
}
