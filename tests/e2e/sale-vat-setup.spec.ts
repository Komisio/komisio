import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { register } from '../helpers/account'
import { p2Fixture } from '../helpers/p2-fixture'
import d from '../../messages/sv.json' with { type: 'json' }

test('DKK manual sale explains missing VAT policy and preserves unknown-result retries', async ({
  page,
}) => {
  const email = `sale-vat-${randomUUID()}@example.test`
  await register(page, email, `K!${randomUUID()}`)
  const f = await p2Fixture(email)
  try {
    await f.db.query(
      `select publish_store_policy($1,$2,(current_store_policy($1)->>'id')::uuid,
        ((current_store_policy($1)->'policy')-'vatModeConsignmentPrivate'-'vatModeStoreOwned') || '{"currency":"DKK"}')`,
      [f.tenant, randomUUID()],
    )
    const item = await f.item('Synthetic Danish manual sale')
    await f.commit()
    await page.goto('/intake/sales#sales-manual')
    const search = page.getByLabel(d.sales.search, { exact: true })
    await search.fill('Synthetic Danish manual sale')
    await search.press('Enter')
    await page.getByRole('button', { name: d.sales.add, exact: true }).click()
    await page.getByLabel(d.sales.confirm, { exact: true }).check()
    const vat = page.getByRole('link', {
      name: d.sales.configureVat,
      exact: true,
    })
    await expect(vat).toHaveAttribute('target', '_blank')
    const commands: unknown[] = []
    await page.route('**/api/intake', async (route) => {
      const command = route.request().postDataJSON()
      if (command.action !== 'recordSale') return route.continue()
      commands.push(command)
      const response = await route.fetch()
      if (commands.length <= 2) {
        expect(response.status()).toBe(409)
        expect((await response.json()).error).toBe('VAT_MODE_NOT_SET')
      }
      // A server failure carrying the same text must not unlock the attempt.
      await route.fulfill({
        response,
        ...(commands.length === 1 ? { status: 500 } : {}),
      })
    })
    await page
      .getByRole('button', { name: d.sales.record, exact: true })
      .click()
    await expect(page.locator('.sale-workspace').getByRole('alert')).toHaveText(
      d.intake.failed,
    )
    await expect(page.locator(`#price-${item}`)).toBeDisabled()
    await expect(
      page.getByRole('link', { name: d.sales.configureVat }),
    ).toHaveCount(0)
    await page
      .getByRole('button', { name: d.intake.retry, exact: true })
      .click()
    await expect(page.locator('.sale-workspace').getByRole('alert')).toHaveText(
      d.intake.saleVatRequired,
    )
    await expect(page.locator(`#price-${item}`)).toBeEnabled()
    await expect(
      page.getByRole('link', { name: d.sales.configureVat }),
    ).toHaveAttribute('href', '/settings#policy-section-vat')
    expect(commands[1]).toEqual(commands[0])
    expect(
      (
        await f.db.query(
          'select count(*)::int n from sales where tenant_id=$1',
          [f.tenant],
        )
      ).rows[0].n,
    ).toBe(0)
    // Synthetic owner makes the policy choice explicitly through the engine.
    await f.asActor(f.actor, () =>
      f.db.query(
        `select publish_store_policy($1,$2,(current_store_policy($1)->>'id')::uuid,
        (current_store_policy($1)->'policy') || '{"vatModeConsignmentPrivate":"consignment_margin"}')`,
        [f.tenant, randomUUID()],
      ),
    )
    await page
      .getByRole('button', { name: d.sales.record, exact: true })
      .click()
    await expect(
      page.getByRole('link', { name: d.sales.open, exact: true }),
    ).toBeVisible()
    await expect(page.locator('.sale-cart li')).toHaveCount(0)
    expect(
      (
        await f.db.query(
          'select currency,total_ore::text from sales where tenant_id=$1',
          [f.tenant],
        )
      ).rows,
    ).toEqual([{ currency: 'DKK', total_ore: '20000' }])
  } finally {
    await f.close()
  }
})

test('reviewing VAT in a new tab retains the cart and requires another confirmation', async ({
  page,
}) => {
  const email = 'vat-review-' + randomUUID() + '@example.test'
  await register(page, email, 'K!' + randomUUID())
  const f = await p2Fixture(email)
  try {
    await f.db.query(
      `select publish_store_policy($1,$2,(current_store_policy($1)->>'id')::uuid,
 (current_store_policy($1)->'policy')-'vatModeConsignmentPrivate')`,
      [f.tenant, randomUUID()],
    )
    const item = await f.item('Synthetic review')
    await f.commit()
    await page.goto('/intake/sales?item=' + item + '#sales-manual')
    const price = page.locator('#price-' + item),
      note = page.locator('#sale-note'),
      confirm = page.getByLabel(d.sales.confirm, { exact: true })
    await expect(
      page.getByText(d.sales.vatBeforeSale, { exact: true }),
    ).toBeVisible()
    await price.fill('109')
    await note.fill('Synthetic reference')
    await confirm.check()
    const popup = page.waitForEvent('popup')
    await page
      .getByRole('link', { name: d.sales.configureVat, exact: true })
      .click()
    const config = await popup
    await config
      .locator('#policy-vatModeConsignmentPrivate')
      .selectOption('consignment_margin')
    await config.locator('#policy-publish input').check()
    await config.locator('#policy-publish button').click()
    await expect(
      config.getByText(d.storePolicy.saved, { exact: true }),
    ).toBeVisible()
    await config.close()
    await page.bringToFront()
    await expect(price).toHaveValue('109')
    await expect(note).toHaveValue('Synthetic reference')
    await expect(confirm).not.toBeChecked()
    await confirm.check()
    await page
      .getByRole('button', { name: d.sales.record, exact: true })
      .click()
    await expect(
      page.getByRole('link', { name: d.sales.open, exact: true }),
    ).toBeVisible()
    expect(
      (
        await f.db.query(
          'select total_ore::text from sales where tenant_id=$1',
          [f.tenant],
        )
      ).rows,
    ).toEqual([{ total_ore: '10900' }])
  } finally {
    await f.close()
  }
})
