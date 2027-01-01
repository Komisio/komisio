import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { dictionary, locales } from '../../lib/i18n'
import {
  deliverRegistrationNotices,
  handleRegistrationNotices,
} from '../../lib/engine/registration-notices'

const recipient = [randomUUID(), 'example.test'].join('@')
const notice = {
  to: recipient,
  storeName: 'Synthetic',
  pending: 7,
  messageId: randomUUID(),
  locale: 'de',
}
const env = {
  NEXT_PUBLIC_APP_URL: 'https://example.test',
  SELLER_EMAIL_DELIVERY: 'resend',
  SELLER_EMAIL_ALLOWLIST: recipient,
  SELLER_EMAIL_FROM: [randomUUID(), 'example.test'].join('@'),
  RESEND_API_KEY: randomUUID(),
}
const reg = randomUUID()
const make = (data: unknown) => {
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({ data, error: null })
    .mockResolvedValue({ data: null, error: null })
  return { rpc, client: { rpc } as unknown as SupabaseClient }
}
afterEach(() => vi.unstubAllGlobals())
describe('registration notifications', () => {
  it.each([...locales, 'unsupported'])(
    'sends only store information with the queue link in %s',
    async (locale) => {
      const { client, rpc } = make({ ...notice, locale })
      const fetcher = vi
        .fn()
        .mockResolvedValue(Response.json({ id: randomUUID() }))
      vi.stubGlobal('fetch', fetcher)
      expect(await deliverRegistrationNotices(client, reg, env)).toEqual({
        attempted: 1,
        failed: 0,
      })
      expect(rpc).toHaveBeenCalledWith('claim_registration_notice', {
        p_registration: reg,
      })
      expect(fetcher).toHaveBeenCalledTimes(1)
      const req = fetcher.mock.calls[0][1]
      expect(req.headers['Idempotency-Key']).toBe(
        'komisio-communication/' + notice.messageId,
      )
      const body = JSON.parse(req.body)
      const copy = dictionary(
        locale === 'unsupported' ? 'en' : (locale as (typeof locales)[number]),
      ).selfRegistration.notice
      expect(body.to).toEqual([recipient])
      expect(body.subject).toBe(copy.subject)
      expect(body.text).toBe(
        copy.body.replace('{store}', notice.storeName).replace('{count}', '7') +
          '\n\nhttps://example.test/auth/landing?next=%2Fintake%2Fsellers%2Fregistrations',
      )
      expect(body.text).not.toContain(reg)
    },
  )
  it('stops the scheduled loop on an empty claim and respects the delivery allowlist', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const { client, rpc } = make(notice)
    expect(
      await deliverRegistrationNotices(client, null, {
        ...env,
        SELLER_EMAIL_ALLOWLIST: '',
      }),
    ).toEqual({ attempted: 1, failed: 1 })
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('rejects unexpected facts even if a future RPC includes applicant data', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    await expect(
      deliverRegistrationNotices(
        make({ ...notice, phone: 'private' }).client,
        reg,
        env,
      ),
    ).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('does not send when no work remains', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    expect(
      await deliverRegistrationNotices(make(null).client, null, env),
    ).toEqual({ attempted: 0, failed: 0 })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('requires private scheduler authorization', async () => {
    const req = new Request(
      'https://example.test/api/automation/registration-notices',
    )
    expect((await handleRegistrationNotices(req, {})).status).toBe(404)
    expect(
      (await handleRegistrationNotices(req, { CRON_SECRET: randomUUID() }))
        .status,
    ).toBe(401)
  })
})
