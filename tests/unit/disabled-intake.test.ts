import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { POST as command } from '../../app/api/intake/route'
import {
  GET as download,
  POST as send,
} from '../../app/api/sales/summary/route'
import { GET as scheduled } from '../../app/api/automation/period-notices/route'

const context = vi.hoisted(() => vi.fn())
vi.mock('../../lib/platform/context', () => ({ platformContext: context }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('disabled intake hides reads, writes and background delivery before looking up any store', async () => {
  // Configure both mail paths so an unrelated missing setting cannot
  // accidentally produce the same 404 as the switch under test.
  const origin = 'https://app.example.test'
  const recipient = [randomUUID(), 'example.test'].join('@')
  const tenant = randomUUID(),
    sale = randomUUID()
  const url =
    origin + '/api/sales/summary?' + new URLSearchParams({ tenant, sale })
  for (const [name, value] of Object.entries({
    NEXT_PUBLIC_APP_URL: origin,
    NEXT_PUBLIC_SUPABASE_URL: origin,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'fixture',
    KOMISIO_SALE_SUMMARY_EMAIL_ENABLED: 'true',
    SELLER_EMAIL_DELIVERY: 'resend',
    SELLER_EMAIL_FROM: 'Synthetic sender',
    SELLER_EMAIL_ALLOWLIST: recipient,
    RESEND_API_KEY: 'fixture',
    KOMISIO_PERIOD_NOTICES_EMAIL: recipient,
    KOMISIO_PERIOD_NOTICES_PASSWORD: randomUUID(),
    CRON_SECRET: randomUUID(),
  }))
    vi.stubEnv(name, value)
  const outgoing = vi.fn()
  vi.stubGlobal('fetch', outgoing)
  for (const handler of [command, download, send, scheduled]) {
    const write = handler === command || handler === send
    const request = new Request(url, {
      method: write ? 'POST' : 'GET',
      headers: { origin, 'Content-Type': 'application/json' },
      body: write
        ? JSON.stringify({ tenant, sale, recipient, requestId: randomUUID() })
        : undefined,
    })
    vi.stubEnv('KOMISIO_INTAKE_ENABLED', 'false')
    context.mockClear()
    expect((await handler(request.clone())).status).toBe(404)
    expect(context).not.toHaveBeenCalled()
    vi.stubEnv('KOMISIO_INTAKE_ENABLED', 'true')
    expect((await handler(request)).status).toBe(401)
  }
  expect(outgoing).not.toHaveBeenCalled()
})
