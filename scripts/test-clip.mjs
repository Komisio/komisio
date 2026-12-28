// Local model smoke test. Synthetic patterns only, no calls outside loopback.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { imageVector } from '../lib/assistance/visual-search.ts'

const port = 18791
process.env.KOMISIO_CLIP_TOKEN = randomBytes(32).toString('hex')
process.env.KOMISIO_CLIP_URL = 'http://127.0.0.1:' + port
const service = spawn('python', ['scripts/clip-service.py'], {
  windowsHide: true,
  env: {
    ...process.env,
    KOMISIO_CLIP_PORT: String(port),
  },
})
const signal = AbortSignal.timeout(20000)
try {
  for (let i = 0; i < 80; i++) {
    if (service.exitCode !== null) throw Error('MODEL_START_FAILED')
    const ready = await fetch(process.env.KOMISIO_CLIP_URL + '/encode', {
      method: 'POST',
      signal,
    }).catch(() => null)
    if (ready?.status === 403) break
    await delay(150)
  }
  async function vector(color, jpeg) {
    const im = sharp({
      create: { width: 480, height: 480, channels: 3, background: color },
    }).composite([
      {
        input: Buffer.from(
          '<svg width="480" height="480"><path d="M70 60L220 440L420 30" stroke="white" fill="none" stroke-width="24"/></svg>',
        ),
      },
    ])
    const data = await (jpeg ? im.jpeg({ quality: 65 }) : im.png()).toBuffer()
    return JSON.parse(await imageVector(data, signal))
  }
  const a = await vector('blue', false),
    b = await vector('blue', true),
    c = await vector('red', false)
  const dot = (x, y) => x.reduce((s, n, i) => s + n * y[i], 0)
  assert.equal(a.length, 512)
  assert.ok(dot(a, b) > dot(a, c))
  console.log(
    'CLIP vectors',
    a.length,
    'same design recompressed',
    dot(a, b).toFixed(3),
    'different color',
    dot(a, c).toFixed(3),
  )
} finally {
  service.kill()
}
