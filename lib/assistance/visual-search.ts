import sharp from 'sharp'
import { z } from 'zod'
import { boundedJson } from '../http/bounded-json'
import { photoType } from '../media/reception-photo'

const model = 'clip-vit-b32-int8-v1'
const output = z.object({
  model: z.literal(model),
  vector: z.array(z.number().finite().min(-1).max(1)).length(512),
})
export function clipConfig() {
  try {
    const url = new URL(process.env.KOMISIO_CLIP_URL ?? '')
    const token = process.env.KOMISIO_CLIP_TOKEN?.trim()
    if (
      !token ||
      token.length < 32 ||
      url.username ||
      url.password ||
      url.href !== url.origin + '/' ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && url.hostname === '127.0.0.1')
      )
    )
      return null
    return { url: url.origin + '/encode', token }
  } catch {
    return null
  }
}
export async function imageVector(
  bytes: Uint8Array,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
) {
  const config = clipConfig()
  if (!config) throw Error('MODEL_UNAVAILABLE')
  photoType(bytes)
  const pixels = await sharp(Buffer.from(bytes), {
    limitInputPixels: 20000000,
    autoOrient: true,
    failOn: 'warning',
  })
    .resize(224, 224, { fit: 'cover', position: 'centre', kernel: 'cubic' })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .removeAlpha()
    .timeout({ seconds: 4 })
    .raw()
    .toBuffer()
  if (pixels.length !== 224 * 224 * 3) throw Error('INVALID_IMAGE')
  const response = await transport(config.url, {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    redirect: 'error',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + config.token,
      'Content-Type': 'application/octet-stream',
    },
    body: new Uint8Array(pixels),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Error('IMAGE_UNAVAILABLE')
  }
  const { vector } = output.parse(await boundedJson(response, 32768))
  if (Math.abs(Math.hypot(...vector) - 1) > 0.01)
    throw Error('INVALID_EMBEDDING')
  return JSON.stringify(vector.map((x) => +x.toFixed(7)))
}
