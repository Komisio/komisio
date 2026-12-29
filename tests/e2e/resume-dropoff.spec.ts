import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { register } from '../helpers/account'
import { p2Fixture } from '../helpers/p2-fixture'
import d from '../../messages/sv.json' with { type: 'json' }

test('one open handover leads back to the right seller and multiple handovers open the queue', async ({
  page,
}) => {
  const email = 'resume-' + randomUUID() + '@example.test'
  await register(page, email, 'K!' + randomUUID())
  const f = await p2Fixture(email)
  try {
    const receive = async () =>
      (
        await f.db.query(
          'select receive_bag_with_agreement($1,$2,$3,$4,$5) id',
          [f.tenant, randomUUID(), f.seller, 'Synthetic', f.agreement],
        )
      ).rows[0].id
    const bag = await receive()
    await f.commit()
    await page.setViewportSize({ width: 320, height: 800 })
    await page.goto('/intake/bags/' + bag)
    await expect(page.locator('.continue-intake')).toContainText(
      d.intake.receiptMeaning,
    )
    await page.goto('/')
    const work = page.locator('.continue-intake')
    await expect(work).toContainText('Synthetic P2 seller')
    await expect(work).toContainText(d.bagIntake.allRegistered + ' (0)')
    await work.getByRole('link').click()
    await expect(page).toHaveURL('/intake/bags/' + bag + '/inspect')
    await page.locator('#quick-description').fill('Synthetic bowl')
    await page.locator('#quick-price').fill('95')
    await page.locator('.quick-submit').click()
    await expect(page.locator('.bag-inventory .inventory-row')).toHaveCount(1)
    await page.goto('/')
    await expect(work).toContainText(d.bagIntake.allRegistered + ' (1)')
    await f.asActor(f.actor, receive)
    await page.reload()
    await work.getByRole('link').click()
    await expect(page).toHaveURL('/intake?state=open#bag-queue')
    await expect(page.locator('.received-bag-actions')).toHaveCount(2)
  } finally {
    await f.close()
  }
})
