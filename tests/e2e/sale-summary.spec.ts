import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { register } from '../helpers/account'
import { p2Fixture } from '../helpers/p2-fixture'
import d from '../../messages/sv.json' with { type: 'json' }

test('downloads a private sale summary and leaves financial facts unchanged', async ({
  page,
  request,
}) => {
  const email = `sale-summary-${randomUUID()}@example.test`
  await register(page, email, `K!${randomUUID()}`)
  const f = await p2Fixture(email)
  try {
    const item = await f.item('Blå kavaj TEST')
    const sale = randomUUID()
    await f.db.query(
      "select record_sale($1,$2,'manual','SUMMARY-TEST',now(),'SEK',$3::jsonb)",
      [f.tenant, sale, JSON.stringify([{ itemId: item, priceOre: 17500 }])],
    )
    const line = (
      await f.db.query('select id from sale_lines where sale_id=$1', [sale])
    ).rows[0].id
    await f.db.query('select record_return($1,$2,$3,$4,$5)', [
      f.tenant,
      randomUUID(),
      line,
      17500,
      'INTERNAL_RETURN_NOTE',
    ])
    const dispatch = (
      await f.db.query('select claim_sale_summary_mail($1,$2,$3) id', [
        f.tenant,
        sale,
        randomUUID(),
      ])
    ).rows[0].id
    await f.db.query("select report_sale_summary_mail($1,$2,'sent')", [
      f.tenant,
      dispatch,
    ])
    await f.commit()
    const before = (
      await f.db.query(
        'select count(*)::int n from seller_ledger_entries where tenant_id=$1',
        [f.tenant],
      )
    ).rows[0].n
    await page.goto(`/intake/sales/${sale}`)
    const link = page.getByRole('link', {
      name: d.saleSummary.download,
      exact: true,
    })
    await expect(link).toBeVisible()
    const history = page.getByText(d.saleSummary.mail.history, { exact: false })
    await history.click()
    await expect(
      page.getByText(d.saleSummary.mail.sent, { exact: true }),
    ).toHaveCount(0)
    const record = page
      .getByRole('listitem')
      .filter({ hasText: d.saleSummary.mail.report.sent })
    await expect(record).toContainText(f.actor.slice(0, 8))
    await expect(record).not.toContainText(d.saleSummary.mail.sent)
    await expect(record.locator('time')).toHaveAttribute('datetime', /.+/)
    if (process.env.KOMISIO_SALE_SUMMARY_EMAIL_ENABLED !== 'true') {
      await expect(
        page.getByText(d.saleSummary.mail.title, { exact: true }),
      ).toHaveCount(0)
    } else {
      // Only run with a synthetic sender configuration. Intercept the request
      // before it reaches the transport, including the lost-response case.
      const mail = d.saleSummary.mail
      const form = page.getByText(mail.title, { exact: true })
      const address = page.getByLabel(mail.recipient)
      const recipient = [randomUUID(), 'example.test'].join('@')
      const button = page.getByRole('button', { name: mail.send })
      let attempts = 0
      let release!: () => void
      const pending = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.route('**/api/sales/summary', async (route) => {
        const req = route.request()
        expect(req.method()).toBe('POST')
        expect(req.postDataJSON()).toMatchObject({
          tenant: f.tenant,
          sale,
          recipient,
        })
        attempts++
        if (attempts === 1) {
          await pending
          await route.fulfill({ json: { status: 'sent' } })
        } else {
          await route.abort('timedout')
        }
      })
      await form.click()
      await address.fill(recipient)
      await form.click()
      await form.click()
      await expect(address).toHaveValue('')
      await address.fill(recipient)
      await button.dblclick()
      await expect(address).toBeDisabled()
      await expect(address).toHaveValue('')
      release()
      await expect(page.getByText(mail.sent, { exact: true })).toBeVisible()
      expect(attempts).toBe(1)
      await address.fill(recipient)
      await button.click()
      await expect(
        page.getByText(mail.unconfirmed, { exact: true }),
      ).toBeVisible()
      await expect(address).toHaveValue('')
      expect(page.url()).not.toContain(recipient)
      expect(attempts).toBe(2)
      await page.unroute('**/api/sales/summary')
    }
    const path = await link.getAttribute('href')
    const event = page.waitForEvent('download')
    await link.click()
    const download = await event
    expect(download.suggestedFilename()).toBe(`sale-summary-${sale}.pdf`)
    const bytes = await readFile((await download.path())!)
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-')
    await download.saveAs(test.info().outputPath('sale-summary.pdf'))
    expect((await request.get(path!)).status()).toBe(401)
    expect(
      (await page.request.get(path!.replace(f.tenant, randomUUID()))).status(),
    ).toBe(409)
    expect(
      (await page.request.get(path!.replace(sale, randomUUID()))).status(),
    ).toBe(404)
    expect(
      (
        await f.db.query(
          'select count(*)::int n from seller_ledger_entries where tenant_id=$1',
          [f.tenant],
        )
      ).rows[0].n,
    ).toBe(before)
    expect(
      (
        await f.db.query('select total_ore from sales where id=$1', [sale])
      ).rows[0].total_ore.toString(),
    ).toBe('17500')
  } finally {
    await f.close()
  }
})
