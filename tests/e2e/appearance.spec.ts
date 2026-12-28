import { expect, test } from '@playwright/test'

test('login uses only the selected build appearance', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/operator-theme/'))
      requests.push(r.url())
  })
  await page.goto('/login')
  const root = page.locator('html')
  const sheet = page.locator('link[rel="stylesheet"][href^="/operator-theme/"]')
  if (!process.env.KOMISIO_APPEARANCE) {
    expect(await root.getAttribute('data-appearance')).toBeNull()
    await expect(sheet).toHaveCount(0)
    expect(requests).toEqual([])
    return
  }
  await expect(root).toHaveAttribute('data-appearance', 'custom')
  const href = await sheet.getAttribute('href')
  expect(href).toMatch(/^\/operator-theme\/[a-f0-9]{64}\/theme\.css$/)
  expect(requests).toContain(new URL(href!, page.url()).href)
  expect(await sheet.evaluate((el: HTMLLinkElement) => !!el.sheet)).toBe(true)
  for (const path of ['/icon.svg', '/apple-icon.png']) {
    const response = await page.request.get(path)
    expect(response.ok()).toBe(true)
    expect(response.headers()['content-type']).toMatch(/^image\//)
  }
})
