import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { localTestUrl } from '../helpers/local-services'
import { register } from '../helpers/account'
import { p2Fixture } from '../helpers/p2-fixture'
import d from '../../messages/sv.json' with { type: 'json' }

// The local installation switch is global, as in p3-plans. Use the serial
// browser suite. No live Checkout, e-mail or payment transport is involved.
test('owner sees local terms and keeps selling existing stock after trial expiry', async ({
  page,
}) => {
  const email = 'subscription-' + randomUUID() + '@example.test'
  await page.setViewportSize({ width: 360, height: 800 })
  await register(page, email, 'K!' + randomUUID())
  const f = await p2Fixture(email)
  try {
    const item = await f.item('Synthetic bowl')
    await f.commit()
    await f.db.query('select komisio_private.enable_hosted_subscriptions($1)', [
      f.actor,
    ])
    await page.goto('/settings?tab=store#subscription')
    const panel = page.locator('#subscription')
    await expect(panel).toContainText(d.plans.hosted.country)
    await expect(
      panel.getByRole('button', { name: d.plans.hosted.subscribe }),
    ).toHaveCount(0)
    await panel.getByRole('link', { name: d.plans.hosted.country }).click()
    await expect(page.locator('#profile-country')).toBeVisible()
    await f.asActor(f.actor, () =>
      f.db.query('select publish_store_profile($1,$2,null,$3::jsonb)', [
        f.tenant,
        randomUUID(),
        JSON.stringify({
          address: { country: 'NO', street: '', postalCode: '', city: '' },
          contact: { email: '', phone: '', website: '' },
          openingHours: [],
          accepts: '',
          concept: '',
          language: 'sv',
        }),
      ]),
    )
    await page.goto('/settings?tab=store#subscription')
    await expect(panel).toContainText('299 NOK')
    // Two tabs start Checkout concurrently. Both must use the same Stripe
    // idempotency key and the same absolute trial deadline.
    const { Client } = createRequire(import.meta.url)('pg')
    const second = new Client({
      connectionString: localTestUrl(
        'TEST_DATABASE_URL',
        'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
      ),
    })
    await second.connect()
    try {
      await second.query('begin')
      await second.query('set local role authenticated')
      await second.query("select set_config('request.jwt.claims',$1,true)", [
        JSON.stringify({ sub: f.actor, role: 'authenticated' }),
      ])
      const sql = 'select reserve_hosted_checkout($1) as reservation'
      const first = await second.query(sql, [f.tenant])
      const concurrent = f.asActor<{
        rows: { reservation: { country: string } }[]
      }>(f.actor, () => f.db.query(sql, [f.tenant]))
      await second.query('commit')
      const next = await concurrent
      expect(next.rows[0].reservation).toEqual(first.rows[0].reservation)
      expect(next.rows[0].reservation.country).toBe('NO')
    } finally {
      await second.end()
    }
    await expect(panel).toContainText(d.plans.hosted.free)
    await f.db.query('begin')
    await f.db.query(
      "select set_config('komisio.plan_transition','engine',true)",
    )
    await f.db.query(
      "update tenant_plans set trial_ends_at=now()-interval '1 minute' where tenant_id=$1",
      [f.tenant],
    )
    await f.db.query('commit')
    await page.goto('/intake/quick')
    await expect(page.locator('main')).toContainText(d.plans.hosted.free)
    await expect(page.locator('#quick-price')).toHaveCount(0)
    await page.goto('/intake#bag-receiving')
    await expect(page.locator('#bag-receiving')).toContainText(
      d.plans.hosted.free,
    )
    await expect(
      f.asActor(f.actor, () => f.item('Synthetic denied item')),
    ).rejects.toThrow('PLAN_INTAKE_PAUSED')
    await f.asActor(f.actor, async () => {
      const sale = randomUUID()
      await f.db.query(
        "select record_sale($1,$2,'manual','SUBSCRIPTION-TEST',now(),'SEK',$3::jsonb)",
        [f.tenant, sale, JSON.stringify([{ itemId: item, priceOre: 20000 }])],
      )
      const line = (
        await f.db.query('select id from sale_lines where sale_id=$1', [sale])
      ).rows[0].id
      await f.db.query('select record_return($1,$2,$3,20000,$4)', [
        f.tenant,
        randomUUID(),
        line,
        'Synthetic return',
      ])
      await f.db.query('select adjust_seller_ledger($1,$2,$3,20000,$4)', [
        f.tenant,
        randomUUID(),
        f.seller,
        'Synthetic opening balance',
      ])
      await f.db.query('select request_payout($1,$2,$3,10000)', [
        f.tenant,
        randomUUID(),
        f.seller,
      ])
    })
    // Materialize the expired trial before disabling the local worker. A
    // pending expiry would otherwise be counted by the next database suite.
    await f.db.query('select komisio_private.expire_plans()')
    expect(
      (
        await f.db.query('select state from tenant_plans where tenant_id=$1', [
          f.tenant,
        ])
      ).rows[0].state,
    ).toBe('free')
    await page.goto('/intake/sales')
    await expect(page.locator('main')).toBeVisible()
  } finally {
    await f.db.query('rollback')
    await f.db.query(
      'update platform_settings set billing_enabled=false,hosted_subscriptions=false',
    )
    await f.db.query('delete from platform_hosts where user_id=$1', [f.actor])
    await f.close()
  }
})
