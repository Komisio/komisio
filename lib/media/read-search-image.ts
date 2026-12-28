import { photoLimit, photoType } from './reception-photo'
export async function readSearchImage(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) throw Error('INVALID_IMAGE')
  let size = 0
  const chunks: Uint8Array[] = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > photoLimit) {
      await reader.cancel()
      throw Error('INVALID_IMAGE')
    }
    chunks.push(value)
  }
  const bytes = Buffer.concat(chunks)
  photoType(bytes)
  return bytes
}
