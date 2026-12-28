import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const files = [
  'theme.css',
  'wordmark.svg',
  'mark.svg',
  'welcome.svg',
  'favicon.svg',
  'icon.png',
  'body.ttf',
  'display.ttf',
  'body-OFL.txt',
  'display-OFL.txt',
] as const
const maxBytes = 8 * 1024 * 1024

// Only an operator, never a request, can select the package. Network inputs
// are immutable by digest. Do not copy the source URL into the client bundle.
async function readSource(source: string) {
  if (isAbsolute(source)) return readFile(source)
  const url = new URL(source)
  const digest = url.hash.slice(1)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    throw new Error(
      'Expected an absolute local path or SHA-256 pinned HTTPS URL',
    )
  url.hash = ''
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok || !response.body)
    throw new Error('Could not read the store appearance')
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = response.body.getReader()
  while (true) {
    const { value: chunk, done } = await reader.read()
    if (done) break
    total += chunk.length
    if (total > maxBytes) {
      await reader.cancel()
      throw new Error('Oversized store appearance')
    }
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  if (createHash('sha256').update(bytes).digest('hex') !== digest)
    throw new Error('Store appearance digest mismatch')
  return bytes
}

export async function installStoreAppearance(
  source: string | undefined,
  root: string,
) {
  if (!source) return null
  const bytes = await readSource(source)
  if (bytes.length > maxBytes) throw new Error('Oversized store appearance')
  const pack = JSON.parse(bytes.toString('utf8'))
  if (
    pack?.target !== 'store' ||
    pack.version !== 1 ||
    !pack.files ||
    Object.keys(pack.files).length !== files.length
  )
    throw new Error('Expected a version 1 store appearance')
  const assets = files.map((name) => {
    const value = pack.files[name]
    if (
      typeof value !== 'string' ||
      !value ||
      Buffer.from(value, 'base64').toString('base64') !== value
    )
      throw new Error('Invalid store appearance asset: ' + name)
    return { name, data: Buffer.from(value, 'base64') }
  })
  const digest = createHash('sha256').update(bytes).digest('hex')
  const folder = join(root, 'public', 'operator-theme', digest)
  await mkdir(folder, { recursive: true })
  await Promise.all(
    assets.map(({ name, data }) => writeFile(join(folder, name), data)),
  )
  return '/operator-theme/' + digest
}
