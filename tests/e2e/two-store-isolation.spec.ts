import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { register } from '../helpers/account'
import { p2Fixture } from '../helpers/p2-fixture'

async function openStore(page: Page) {
  const email = [randomUUID(), 'example.test'].join('@')
  await register(page, email, 'K!' + randomUUID())
  const fixture = await p2Fixture(email)
  try {
    const itemId = await fixture.item('Synthetic coat')
    const sale = randomUUID()
    await fixture.db.query(
      "select record_sale($1,$2,'manual','SAME-POS-REFERENCE','2026-10-20T12:00:00Z','SEK',$3::jsonb)",
      [fixture.tenant, sale, JSON.stringify([{ itemId, priceOre: 12505 }])],
    )
    const { rows } = await fixture.db.query(
      'select id from sale_lines where tenant_id=$1 and sale_id=$2',
      [fixture.tenant, sale],
    )
    await fixture.commit()
    return { ...fixture, sale, line: rows[0].id as string }
  } catch (error) {
    await fixture.close()
    throw error
  }
}

test('sale reads and refund commands respect the active store and current role', async ({
  browser,
  page,
  baseURL,
}) => {
  const other = await browser.newPage({ baseURL })
  const a = await openStore(page)
  try {
    const b = await openStore(other)
    try {
      const origin = new URL(page.url()).origin
      const read = (tenant: string, sale: string) =>
        page.request.get(`/api/sales/summary?tenant=${tenant}&sale=${sale}`)
      const refund = {
        action: 'recordReturn',
        tenantId: b.tenant,
        requestId: randomUUID(),
        saleLineId: b.line,
        refund: '125.05',
        reason: 'Synthetic refund',
        occurredAt: '2026-10-21T12:00:00Z',
      }
      const post = (session: Page) =>
        session.request.post('/api/intake', {
          headers: { origin },
          data: refund,
        })
      expect((await read(a.tenant, a.sale)).status()).toBe(200)
      expect((await read(a.tenant, b.sale)).status()).toBe(404)
      expect((await read(b.tenant, b.sale)).status()).toBe(409)
      expect((await post(page)).status()).toBe(409)
      await b.db.query(
        "insert into tenant_members(tenant_id,user_id,role) values($1,$2,'readonly')",
        [b.tenant, a.actor],
      )
      await a.asActor(a.actor, () =>
        a.db.query('select set_active_tenant($1)', [b.tenant]),
      )
      const summary = await read(b.tenant, b.sale)
      expect(summary.status()).toBe(200)
      expect(summary.headers()['content-disposition']).toBe(
        `attachment; filename="sale-summary-${b.sale}.pdf"`,
      )
      expect((await read(b.tenant, a.sale)).status()).toBe(404)
      expect((await read(a.tenant, a.sale)).status()).toBe(409)
      expect((await post(page)).status()).toBe(403)
      const returns = async () =>
        (
          await b.db.query(
            'select tenant_id,refund_ore::int as amount from sale_returns where tenant_id in ($1,$2)',
            [a.tenant, b.tenant],
          )
        ).rows
      expect(await returns()).toEqual([])
      for (let n = 0; n < 2; n++) {
        const response = await post(other)
        expect(response.status()).toBe(200)
        expect(await response.json()).toMatchObject({
          ok: true,
          id: refund.requestId,
        })
      }
      expect(await returns()).toEqual([{ tenant_id: b.tenant, amount: 12505 }])
    } finally {
      await b.close()
    }
  } finally {
    await a.close()
    await other.close()
  }
})
