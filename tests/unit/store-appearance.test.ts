import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { installStoreAppearance } from '../../scripts/store-appearance'
const files = Object.fromEntries(
  [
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
  ].map((name) => [name, Buffer.from('fixture ' + name).toString('base64')]),
)
const pack = JSON.stringify({ version: 1, target: 'store', files })
let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'store-appearance-'))
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(dir, { recursive: true, force: true })
})
describe('store appearance', () => {
  it('does no work by default', async () => {
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    expect(await installStoreAppearance(undefined, dir)).toBeNull()
    expect(request).not.toHaveBeenCalled()
    expect(await readdir(dir)).toEqual([])
  })
  it('installs only fixed files, and does not implicitly opt in on subsequent builds', async () => {
    const input = join(dir, 'local.json')
    await writeFile(input, pack)
    const prefix = await installStoreAppearance(input, dir)
    expect(prefix).toMatch(/^\/operator-theme\/[a-f0-9]{64}$/)
    expect(
      await readFile(join(dir, 'public', prefix!, 'theme.css'), 'utf8'),
    ).toBe('fixture theme.css')
    expect(await installStoreAppearance('', dir)).toBeNull()
  })
  it('rejects unknown targets, filenames and broken base64 before writing', async () => {
    const input = join(dir, 'local.json')
    for (const body of [
      pack.replace('store', 'mobile'),
      pack.replace('icon.png', '../x.png'),
      JSON.stringify({
        target: 'store',
        version: 1,
        files: { ...files, 'theme.css': '%' },
      }),
    ]) {
      await writeFile(input, body)
      await expect(installStoreAppearance(input, dir)).rejects.toThrow()
    }
    expect(await readdir(dir)).toEqual(['local.json'])
  })
  it('requires an exact digest on an HTTPS source', async () => {
    const request = vi.fn(async () => new Response(pack))
    vi.stubGlobal('fetch', request)
    const url = 'https://styles.example.test/v1'
    await expect(installStoreAppearance(url, dir)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
    await expect(
      installStoreAppearance(url + '#' + '0'.repeat(64), dir),
    ).rejects.toThrow(/digest mismatch/)
    const hash = createHash('sha256').update(pack).digest('hex')
    expect(await installStoreAppearance(url + '#' + hash, dir)).toBe(
      '/operator-theme/' + hash,
    )
  })
})
