import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { register } from '../helpers/account'
import { p2Fixture } from '../helpers/p2-fixture'
import d from '../../messages/sv.json' with { type: 'json' }

// Run serially with the other local hosted billing fixtures. No Checkout.
test('owner countdown changes emphasis and switches to free without a reload', async ({
  page,
}, testInfo) => {
  test.setTimeout(90000)
  const email = 'countdown-' + randomUUID() + '@example.test'
  await page.setViewportSize({ width: 360, height: 800 })
  await register(page, email, 'K!' + randomUUID())
  const f = await p2Fixture(email)
  const banner = page.locator('[role="status"][data-stage]')
  const h = d.plans.hosted
  const setEnd = async (days: number | null) => {
    await f.db.query('begin')
    await f.db.query(
      "select set_config('komisio.plan_transition','engine',true)",
    )
    await f.db.query(
      `update tenant_plans set trial_ends_at=case
      when $2::integer is null then clock_timestamp()+interval '8 seconds'
      else (((now() at time zone 'Europe/Stockholm')::date+$2::integer)+time '12:00') at time zone 'Europe/Stockholm' end
      where tenant_id=$1`,
      [f.tenant, days],
    )
    await f.db.query('commit')
  }
  try {
    await f.commit()
    await f.db.query('select komisio_private.enable_hosted_subscriptions($1)', [
      f.actor,
    ])
    await setEnd(31)
    await page.goto('/settings?tab=store#subscription')
    await expect(banner).toHaveAttribute('data-stage', 'early')
    await expect(banner).toContainText(h.days.replace('{days}', '31'))
    await expect(banner).not.toContainText('SEK')
    await banner.screenshot({ path: testInfo.outputPath('trial-31.png') })
    await setEnd(30)
    await page.reload()
    await expect(
      banner.getByRole('link', { name: h.setCountry }),
    ).toHaveAttribute('href', '/settings?tab=profile#profile-country')
    await f.asActor(f.actor, () =>
      f.db.query('select publish_store_profile($1,$2,null,$3::jsonb)', [
        f.tenant,
        randomUUID(),
        JSON.stringify({
          address: { country: 'SE', street: '', postalCode: '', city: '' },
          contact: { email: '', phone: '', website: '' },
          openingHours: [],
          accepts: '',
          concept: '',
          language: 'sv',
        }),
      ]),
    )
    for (const [days, stage, width] of [
      [30, 'month', 1280],
      [14, 'soon', 360],
      [3, 'final', 360],
      [1, 'final', 1280],
    ] as const) {
      await page.setViewportSize({ width, height: 800 })
      await setEnd(days)
      await page.goto('/intake/quick')
      await expect(banner).toHaveAttribute('data-stage', stage)
      await expect(banner).toContainText(
        days === 1 ? h.oneDay : h.days.replace('{days}', String(days)),
      )
      await expect(banner).toContainText('299 SEK')
      await expect(
        banner.getByRole('link', { name: days <= 3 ? h.choose : h.terms }),
      ).toHaveAttribute('href', '/settings?tab=store#subscription')
      expect(
        await banner.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true)
      await banner.screenshot({
        path: testInfo.outputPath('trial-' + days + '.png'),
      })
    }
    await banner.getByRole('link', { name: h.choose }).click()
    await expect(page.locator('#subscription')).toContainText(h.oneDay)
    await setEnd(null)
    await page.goto('/intake/quick')
    await expect(banner).toHaveAttribute('data-stage', 'final')
    await expect(page.locator('main')).toContainText(h.free, { timeout: 20000 })
    await expect(banner).toHaveCount(0)
    await expect(page.locator('#quick-price')).toHaveCount(0)
    await f.db.query('select komisio_private.expire_plans()')
  } finally {
    await f.db.query('rollback')
    await f.db.query(
      'update platform_settings set billing_enabled=false,hosted_subscriptions=false',
    )
    await f.db.query('delete from platform_hosts where user_id=$1', [f.actor])
    await f.close()
  }
})
