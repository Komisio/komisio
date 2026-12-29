import { test, expect } from '@playwright/test'
import { randomUUID, createHash } from 'node:crypto'
import { register } from '../helpers/account'
import { p2Fixture } from '../helpers/p2-fixture'
import d from '../../messages/sv.json' with { type: 'json' }

// Serial, like hosted-subscriptions. No external payment or email transport.
test('EU prompts accompany both purchases and host alerts clear on deletion', async ({
  page,
}) => {
  const email = 'vat-' + randomUUID() + '@example.test'
  await page.setViewportSize({ width: 360, height: 800 })
  await register(page, email, 'K!' + randomUUID())
  const f = await p2Fixture(email)
  const worker = randomUUID()
  const ref = () => createHash('sha256').update(randomUUID()).digest('hex')
  const customer = ref(),
    tax = ref()
  const event = 'evt_' + randomUUID().replaceAll('-', '')
  let previous = false
  try {
    await f.db.query('select publish_store_profile($1,$2,null,$3::jsonb)', [
      f.tenant,
      randomUUID(),
      JSON.stringify({
        address: { country: 'DE', street: '', postalCode: '', city: '' },
        contact: { email: '', phone: '', website: '' },
        openingHours: [],
        accepts: '',
        concept: '',
        language: 'sv',
      }),
    ])
    await f.commit()
    previous = (
      await f.db.query('select ai_credits_enabled from platform_settings')
    ).rows[0].ai_credits_enabled
    await f.db.query('select komisio_private.enable_hosted_subscriptions($1)', [
      f.actor,
    ])
    await f.db.query('update platform_settings set ai_credits_enabled=true')
    await page.goto('/settings?tab=store#subscription')
    await expect(
      page
        .locator('#subscription')
        .getByRole('button', { name: d.plans.hosted.subscribe }),
    ).toHaveAccessibleDescription(d.vat.prompt)
    await page.goto('/settings?tab=credits')
    await expect(
      page.locator('button[aria-describedby="credits-vat-hint"]'),
    ).toHaveAccessibleDescription(d.vat.prompt)
    await f.db.query(
      'insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())',
      [worker, worker + '@example.test'],
    )
    await f.db.query('select komisio_private.register_billing_actor($1)', [
      worker,
    ])
    await f.asActor(worker, async () => {
      await f.db.query(
        "select record_stripe_vat($1,'updated',10,false,$2,$3,'unverified')",
        [event, customer, tax],
      )
      await f.db.query(
        "select record_ai_credit_purchase($1,$2,10000,jsonb_build_object('stripeCustomerRef',$3::text,'paymentStatus','paid','stripeCheckoutRef',$4::text))",
        [event + 'pack', f.tenant, customer, ref()],
      )
    })
    await page.goto('/host')
    const reviews = page.getByRole('region', { name: d.vat.title })
    await expect(reviews.getByRole('alert')).toContainText(d.vat.alert)
    await expect(reviews.locator('a[href$="' + event + '"]')).toHaveAttribute(
      'href',
      'https://dashboard.stripe.com/test/events/' + event,
    )
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360)
    await f.asActor(worker, () =>
      f.db.query(
        "select record_stripe_vat($1,'deleted',11,false,$2,$3,'deleted')",
        [event + 'end', customer, tax],
      ),
    )
    await page.reload()
    await expect(
      page.getByRole('heading', { name: d.plans.hostTitle, exact: true }),
    ).toBeVisible()
    await expect(page.getByText(d.vat.loadError)).toHaveCount(0)
    await expect(page.locator('a[href$="' + event + '"]')).toHaveCount(0)
  } finally {
    await f.db.query('rollback')
    await f.db.query(
      'update platform_settings set ai_credits_enabled=$1,billing_enabled=false,hosted_subscriptions=false',
      [previous],
    )
    await f.db.query('delete from platform_hosts where user_id in ($1,$2)', [
      worker,
      f.actor,
    ])
    await f.close()
  }
})
