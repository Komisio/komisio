import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dictionary, locales } from '../../lib/i18n'
import { POST } from '../../app/api/sales/summary/route'

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  summary: vi.fn(),
  render: vi.fn(),
}))
vi.mock('../../lib/platform/context', () => ({
  platformContext: mocks.context,
}))
vi.mock('../../lib/engine/sale-summary', () => ({
  readSaleSummary: mocks.summary,
}))
vi.mock('../../lib/documents/sale-summary-pdf', () => ({
  renderSaleSummaryPdf: mocks.render,
}))

const rpc = vi.fn()
const send = vi.fn()
const origin = 'https://app.example.test'
const tenant = randomUUID()
const sale = randomUUID()
const dispatch = randomUUID()
const recipient = [randomUUID(), 'example.test'].join('@')
const input = { tenant, sale, recipient, requestId: randomUUID() }
const context = {
  active: { id: tenant, role: 'staff' },
  client: { rpc },
  locale: 'sv',
  user: { email_confirmed_at: 'confirmed', app_metadata: {} },
}
function post(payload: unknown = input, source = origin) {
  return POST(
    new Request(origin + '/api/sales/summary', {
      method: 'POST',
      headers: { origin: source, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', send)
  vi.stubEnv('KOMISIO_INTAKE_ENABLED', 'true')
  vi.stubEnv('KOMISIO_SALE_SUMMARY_EMAIL_ENABLED', 'true')
  vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
  vi.stubEnv('SELLER_EMAIL_DELIVERY', 'resend')
  vi.stubEnv('SELLER_EMAIL_ALLOWLIST', recipient)
  vi.stubEnv('SELLER_EMAIL_FROM', 'Test sender')
  vi.stubEnv('RESEND_API_KEY', 'fixture')
  mocks.context.mockResolvedValue(context)
  mocks.summary.mockResolvedValue({
    id: sale,
    locale: 'de',
    status: 'completed',
  })
  mocks.render.mockResolvedValue(Buffer.from('%PDF-fixture'))
  rpc.mockResolvedValue({ data: dispatch, error: null })
  send.mockResolvedValue(Response.json({ id: 'accepted' }))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it.each(locales)(
  'sends only the existing PDF and fixed %s copy and records a recipient-free attempt',
  async (locale) => {
    const summary = { id: sale, locale, status: 'completed' }
    mocks.summary.mockResolvedValue(summary)
    const response = await post()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ status: 'sent' })
    expect(mocks.render).toHaveBeenCalledWith(summary)
    expect(send).toHaveBeenCalledOnce()
    const [url, opts] = send.mock.calls[0]
    expect(url).toBe('https://api.resend.com/emails')
    expect(opts.headers['Idempotency-Key']).toContain(dispatch)
    const d = dictionary(locale).saleSummary
    expect(JSON.parse(opts.body)).toEqual({
      from: 'Test sender',
      to: [recipient],
      subject: d.title,
      text: d.mail.body + '\n\n' + d.notice,
      attachments: [
        {
          filename: 'sale-summary.pdf',
          content_type: 'application/pdf',
          content: Buffer.from('%PDF-fixture').toString('base64'),
        },
      ],
    })
    expect(rpc.mock.calls).toEqual([
      [
        'claim_sale_summary_mail',
        { p_tenant: tenant, p_sale: sale, p_request: input.requestId },
      ],
      [
        'report_sale_summary_mail',
        { p_tenant: tenant, p_dispatch: dispatch, p_status: 'sent' },
      ],
    ])
  },
)
it.each([
  null,
  { ...context, support: {} },
  { ...context, mfaRequired: true },
  { ...context, user: { email_confirmed_at: null } },
  {
    ...context,
    user: {
      ...context.user,
      app_metadata: { komisio_password_recovery_pending: true },
    },
  },
  { ...context, active: { id: tenant, role: 'readonly' } },
  { ...context, active: null },
  { ...context, active: { id: sale, role: 'owner' } },
])('requires a verified active staff session', async (ctx) => {
  mocks.context.mockResolvedValue(ctx)
  expect((await post()).ok).toBe(false)
  expect(mocks.summary).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})
it('blocks cross-origin, multiple addresses, custom content, disabled and restricted delivery before reading a sale', async () => {
  expect((await post(input, 'https://other.example.test')).status).toBe(403)
  expect(
    (await post({ ...input, recipient: [recipient, recipient].join(',') }))
      .status,
  ).toBe(400)
  expect((await post({ ...input, subject: 'override' })).status).toBe(400)
  vi.stubEnv('KOMISIO_SALE_SUMMARY_EMAIL_ENABLED', 'false')
  expect((await post()).ok).toBe(false)
  vi.stubEnv('KOMISIO_SALE_SUMMARY_EMAIL_ENABLED', 'true')
  vi.stubEnv('SELLER_EMAIL_ALLOWLIST', '')
  expect((await post()).ok).toBe(false)
  expect(mocks.summary).not.toHaveBeenCalled()
  expect(rpc).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})
it('requires a completed sale, a rendered PDF and a fresh dispatch grant', async () => {
  mocks.summary
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ status: 'reversed' })
  expect((await post()).status).toBe(404)
  expect((await post()).status).toBe(409)
  mocks.render.mockRejectedValueOnce(new Error(recipient))
  expect(await (await post()).text()).not.toContain(recipient)
  expect(rpc).not.toHaveBeenCalled()
  rpc
    .mockResolvedValueOnce({ error: { message: 'EMAIL_DAILY_CAP' } })
    .mockResolvedValueOnce({ data: null, error: null })
  expect((await post()).status).toBe(429)
  expect((await (await post()).json()).status).toBe('unconfirmed')
  expect(send).not.toHaveBeenCalled()
})
it('distinguishes rejection, timeout and missing audit confirmation without retries or leaking provider errors', async () => {
  send
    .mockResolvedValueOnce(new Response(recipient, { status: 400 }))
    .mockRejectedValueOnce(new Error(recipient))
  expect(await (await post()).json()).toEqual({ status: 'failed' })
  expect(await (await post()).json()).toEqual({ status: 'unconfirmed' })
  rpc
    .mockResolvedValueOnce({ data: dispatch, error: null })
    .mockResolvedValueOnce({ error: { message: recipient } })
  expect(await (await post()).json()).toEqual({ status: 'unconfirmed' })
  expect(send).toHaveBeenCalledTimes(3)
  expect(
    rpc.mock.calls
      .filter(([name]) => name === 'report_sale_summary_mail')
      .map(([, args]) => args.p_status),
  ).toEqual(['failed', 'unconfirmed', 'sent'])
})
