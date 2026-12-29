import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { register } from '../helpers/account'
import d from '../../messages/sv.json' with { type: 'json' }

test('an owner can start with one seller and price consecutive items on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/register?lang=sv')
  await register(
    page,
    'store-start-' + randomUUID() + '@example.test',
    'K!' + randomUUID(),
  )
  await page.getByLabel('Butikens namn', { exact: true }).fill('Synthetic shop')
  await page
    .getByRole('button', { name: 'Skapa min butik', exact: true })
    .click()
  const start = page.locator('.store-start')
  await expect(start).toContainText(d.dashboard.begin)
  await expect(page.locator('.dashboard-metrics')).toHaveCount(0)
  await expect(
    page.locator('.step').filter({ hasText: d.stepPolicy }),
  ).not.toContainText(d.complete)
  await start.getByRole('link', { name: d.dashboard.sortLater }).click()
  await expect(page.locator('#seller-name')).toBeVisible()
  await page.goto('/')
  await start.getByRole('link', { name: d.dashboard.priceNow }).click()
  await page.locator('#seller-name').fill('Synthetic seller')
  await page
    .locator('#seller-email')
    .fill('seller-' + randomUUID() + '@example.test')
  await page
    .getByRole('button', { name: d.intake.saveSeller, exact: true })
    .click()
  await expect(page.locator('.quick-item')).toBeVisible()
  await expect(page.locator('.quick-more')).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await expect(page.locator('#quick-brand')).toBeHidden()
  await expect(page.locator('.store-terms')).toBeVisible()
  const price = page.locator('#quick-price')
  const save = page.locator('.quick-submit')
  const gap = await save.evaluate(
    (e) =>
      e.getBoundingClientRect().top -
      document.querySelector('#quick-price')!.getBoundingClientRect().top,
  )
  expect(gap).toBeLessThan(500)
  await page
    .getByRole('link', { name: d.quickIntake.workspace.openSeller })
    .click()
  await page
    .locator('.seller-workspace-actions a[href*="/intake/quick"]')
    .click()
  await expect(page.locator('#quick-selected-seller')).toContainText(
    'Synthetic seller',
  )
  for (const name of ['Synthetic vase', 'Synthetic mug']) {
    await page.locator('#quick-description').fill(name)
    await price.fill('85')
    await save.click()
    await expect(page.locator('.quick-last-saved')).toContainText(name)
    await expect(page.locator('.quick-last-saved')).toContainText(
      'Synthetic seller',
    )
  }
  await page.goto('/')
  await expect(start).toHaveCount(0)
  await expect(
    page.getByRole('link', { name: d.sales.configureVat }),
  ).toBeVisible()
})
