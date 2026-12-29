import { brotliCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  noticeKinds,
  renderNotice,
  renderOperatorNotice,
  sendDueNotices,
  type DueNotice,
} from '../../lib/engine/plan-notices'
import { loadPlanEmailPack } from '../../lib/platform/plan-email-pack'
import { sendSellerEmailWithId } from '../../lib/platform/seller-email'
import { locales } from '../../lib/i18n'

const origin = 'https://app.example.test'
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XwP2WQAAAABJRU5ErkJggg=='
const encode = (value: unknown) =>
  brotliCompressSync(Buffer.from(JSON.stringify(value))).toString('base64')
const notice: DueNotice = {
  kind: 'trial_start',
  hosted: true,
  days_left: 33,
  locale: 'sv',
  country: 'SE',
  store_name: 'Shop',
  deadline: '2027-01-31T23:00:00Z',
  tenant_id: '20000000-0000-4000-8000-000000000001',
  emails: ['shop@example.test'],
}
const templates = Object.fromEntries(
  locales.flatMap((locale) =>
    [...noticeKinds, 'trial_today'].flatMap((stage) =>
      ['price', 'country'].map((which) => {
        const id = [locale, stage, which].join('.')
        return [
          id,
          {
            subject: id + ' {{store}} {{shortDate}}',
            text:
              '{{store}} {{url}} {{deadline}} {{days}} ' +
              (which === 'price' ? '{{price}}' : ''),
            html: '<img src="cid:test"><a href="{{url}}">{{store}} {{date}} {{timestamp}}</a>',
          },
        ]
      }),
    ),
  ),
)
const raw = { version: 1, templates, images: [{ id: 'test', content: png }] }
const encoded = encode(raw)
const pack = loadPlanEmailPack(encoded)!
const env = {
  KOMISIO_PLAN_EMAIL: encoded,
  SELLER_EMAIL_DELIVERY: 'resend',
  SELLER_EMAIL_FROM: 'sender@example.test',
  SELLER_EMAIL_ALLOWLIST: 'shop@example.test',
  RESEND_API_KEY: 'synthetic',
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('optional operator notices', () => {
  it('uses one store-local date and the right links in every locale and stage', () => {
    for (const locale of locales)
      for (const kind of noticeKinds)
        for (const country of ['SE', null]) {
          const m = renderOperatorNotice(
            { ...notice, locale, kind, country },
            origin,
            pack,
          )
          expect(m.subject).toContain(
            [locale, kind, country ? 'price' : 'country'].join('.'),
          )
          const url =
            origin +
            (!country && kind.startsWith('trial_')
              ? '/settings?tab=profile#profile-country'
              : '/settings?tab=store#subscription')
          expect(m.text).toContain(url)
          expect(m).toMatchObject({ html: expect.stringContaining(url) })
          expect(m.text.includes('299')).toBe(!!country)
          expect(JSON.stringify(m)).not.toContain('{{')
        }
    const m = renderOperatorNotice(notice, origin, pack)
    expect(m.text).toContain('1 februari 2027 33 299\u00a0kr')
    expect(m.subject).toContain('1 februari')
    expect(
      renderOperatorNotice(
        { ...notice, deadline: '2027-03-30T12:15:00Z' },
        origin,
        pack,
      ).text,
    ).toContain('14:15')
    expect(
      renderOperatorNotice(
        { ...notice, kind: 'trial_tomorrow', days_left: 0 },
        origin,
        pack,
      ).subject,
    ).toContain('trial_today')
    expect(
      renderOperatorNotice(
        { ...notice, kind: 'trial_tomorrow', days_left: 1 },
        origin,
        pack,
      ).subject,
    ).toContain('trial_tomorrow')
  })
  it('inserts store names only once and escapes HTML and header line breaks', () => {
    const m = renderOperatorNotice(
      { ...notice, store_name: '<b> & "x"\r\n{{url}} $&' },
      origin,
      pack,
    )
    expect(m.subject).not.toMatch(/[\r\n]/)
    expect(m).toMatchObject({
      html: expect.stringContaining(
        '&lt;b&gt; &amp; &quot;x&quot;  {{url}} $&amp;',
      ),
    })
    expect(m.text).toContain('<b> & "x"  {{url}} $&')
  })
  it('preserves the original notice with no bundle, no template, missing input or legacy billing', () => {
    for (const [row, config] of [
      [notice, null],
      [{ ...notice, days_left: null }, pack],
      [notice, { ...pack, templates: {} }],
      [{ ...notice, hosted: false }, pack],
    ] as const) {
      expect(renderOperatorNotice(row, origin, config)).toEqual(
        renderNotice(row, origin),
      )
    }
    expect(loadPlanEmailPack('')).toBeNull()
  })
  it('rejects invalid packs, unresolved fields and missing assets before delivery', () => {
    for (const source of [
      'bad',
      encode({ ...raw, version: 3 }),
      encode({ ...raw, images: [] }),
      encode({
        ...raw,
        templates: {
          'sv.trial_start.price': {
            subject: '{{bad}}',
            text: '{{url}}',
            html: '{{url}}',
          },
        },
      }),
    ]) {
      expect(() => loadPlanEmailPack(source)).toThrow(
        'Invalid KOMISIO_PLAN_EMAIL',
      )
    }
  })
  it('delivers text, HTML and inline PNGs in one allowlisted request and records once', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: 'msg' })))
    vi.stubGlobal('fetch', fetch)
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: [notice] })
      .mockResolvedValueOnce({ data: true })
    await sendDueNotices({ rpc } as unknown as SupabaseClient, origin, env)
    expect(fetch).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(fetch.mock.calls[0][1].body)
    expect(payload).toMatchObject({
      from: env.SELLER_EMAIL_FROM,
      to: notice.emails,
      html: expect.stringContaining('cid:test'),
      text: expect.stringContaining('Shop'),
      attachments: [
        {
          filename: 'test.png',
          content_id: 'test',
          content_type: 'image/png',
          content: png,
        },
      ],
    })
    expect(rpc).toHaveBeenLastCalledWith(
      'record_plan_notice',
      expect.objectContaining({ p_delivery: 'sent', p_recipients: 1 }),
    )
    await sendDueNotices(
      {
        rpc: vi.fn().mockResolvedValue({ data: [notice] }),
      } as unknown as SupabaseClient,
      origin,
      { ...env, SELLER_EMAIL_ALLOWLIST: 'no@example.test' },
    )
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('only retries a brief throttle with the same delivery key', async () => {
    vi.useFakeTimers()
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('', { status: 429, headers: { 'retry-after': '1' } }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'accepted' })))
    vi.stubGlobal('fetch', fetch)
    const sent = sendSellerEmailWithId(
      {
        communicationId: 'key',
        to: notice.emails[0],
        ...renderOperatorNotice(notice, origin, pack),
      },
      env,
    )
    await vi.advanceTimersByTimeAsync(1100)
    expect((await sent).status).toBe('sent')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[0][1].headers).toEqual(
      fetch.mock.calls[1][1].headers,
    )
    expect(fetch.mock.calls[0][1].body).toBe(fetch.mock.calls[1][1].body)
  })
})
