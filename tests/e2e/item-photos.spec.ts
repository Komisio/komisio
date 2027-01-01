import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { test, expect, type Page, type Request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { createRequire } from 'node:module'
const { Client } = createRequire(import.meta.url)('pg')
import { register } from '../helpers/account'
import { p2Fixture } from '../helpers/p2-fixture'
import de from '../../messages/de.json' with { type: 'json' }
import d from '../../messages/sv.json' with { type: 'json' }

async function photoAccount(page: Page) {
  const email = `item-photos-${randomUUID()}@example.test`
  const password = 'Test!' + randomUUID()
  await register(page, email, password)
  return { email, password }
}

test('gallery retries, defaults and previews', async ({ page }, testInfo) => {
  const { email } = await photoAccount(page)
  const f = await p2Fixture(email)
  try {
    // Persisted PostgreSQL identifiers can predate RFC-shaped derived IDs.
    const legacyId = randomUUID().split('-')
    legacyId[2] = '0' + legacyId[2].slice(1)
    legacyId[3] = '0' + legacyId[3].slice(1)
    const item = await f.item('Photo test jacket', legacyId.join('-'))
    await f.commit()
    await page.goto(`/intake/items/${item}#item-photos`)
    const gallery = page.getByRole('region', {
      name: d.itemPhotos.title,
      exact: true,
    })
    const file = (color: string) =>
      sharp({
        create: { width: 32, height: 48, channels: 3, background: color },
      })
        .png()
        .toBuffer()
    // The server saves successfully, but the first response is lost in transit.
    await page.route('**/api/items/*/photos?*', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await route.fetch()
      await route.abort('failed')
    })
    await gallery.getByLabel(d.itemPhotos.add).setInputFiles({
      name: 'synthetic-blue.png',
      mimeType: 'image/png',
      buffer: await file('blue'),
    })
    await expect(gallery.getByRole('alert')).toHaveText(
      d.itemPhotos.unconfirmed,
    )
    await expect(gallery.getByLabel(d.itemPhotos.add)).toBeDisabled()
    await page.unroute('**/api/items/*/photos?*')
    await gallery
      .getByRole('button', { name: d.itemPhotos.retry, exact: true })
      .click()
    await expect(gallery.locator('figure')).toHaveCount(1)
    await expect(gallery.getByLabel(d.itemPhotos.add)).toBeEnabled()
    await gallery.getByLabel(d.itemPhotos.add).setInputFiles({
      name: 'synthetic-red.png',
      mimeType: 'image/png',
      buffer: await file('red'),
    })
    await expect(gallery.locator('figure')).toHaveCount(2)
    // The visually hidden file input must stay within its own field.
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    // An ordinary store keeps the existing gallery even with multiple photos.
    await expect(
      page.getByText(d.shopifyPhotoPreview.title, { exact: true }),
    ).toHaveCount(0)
    await gallery
      .getByRole('button', { name: d.itemPhotos.setDefault, exact: true })
      .click()
    await expect(gallery.locator('figure').nth(1)).toHaveAttribute(
      'data-default',
      'true',
    )
    const snapshot = async () =>
      f.asActor(
        f.actor,
        async () =>
          (
            await f.db.query('select item_photo_state($1,$2) as states', [
              f.tenant,
              [item],
            ])
          ).rows[0].states[0],
      )
    const state = await snapshot()
    expect(state.revision).toBe(3)
    expect(state.photos).toHaveLength(2)
    await page.goto('/intake/lifecycle')
    const row = page.locator(`#lifecycle-${item}`)
    const expand = row.getByRole('button', {
      name: 'Photo test jacket',
      exact: true,
    })
    await expect(expand).toBeVisible()
    expect((await expand.boundingBox())!.height).toBeLessThanOrEqual(48)
    const icon = row.getByRole('button', {
      name: d.itemPhotos.preview.replace('{count}', '2'),
    })
    await icon.hover()
    const preview = page.getByRole('tooltip')
    await expect(preview.locator('img')).toHaveAttribute(
      'src',
      new RegExp(state.defaultPhotoId),
    )
    await expect
      .poll(() =>
        preview
          .locator('img')
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0)
    await page.screenshot({
      path: testInfo.outputPath('lifecycle-photo-desktop.png'),
      fullPage: true,
    })
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await icon.focus()
    await expect(preview).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await page.setViewportSize({ width: 375, height: 812 })
    await icon.click()
    await expect(preview).toBeVisible()
    await expect(row).toHaveAttribute('data-open', 'false')
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    const box = (await preview.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(375)
    await page.screenshot({
      path: testInfo.outputPath('lifecycle-photo-mobile.png'),
      fullPage: true,
    })
    // Two database sessions race the same observed revision: exactly one may win.
    const clients = [
      new Client({
        connectionString:
          process.env.TEST_DATABASE_URL ??
          'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
      }),
      new Client({
        connectionString:
          process.env.TEST_DATABASE_URL ??
          'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
      }),
    ]
    try {
      for (const c of clients) {
        await c.connect()
        await c.query('set role authenticated')
        await c.query("select set_config('request.jwt.claims',$1,false)", [
          JSON.stringify({ sub: f.actor, role: 'authenticated' }),
        ])
      }
      const results = await Promise.all(
        clients.map((c, i) =>
          c
            .query("select change_item_photo($1,$2,$3,3,'default',$4)", [
              f.tenant,
              randomUUID(),
              item,
              state.photos[i].id,
            ])
            .then(
              () => 'saved',
              (e: Error) => e.message,
            ),
        ),
      )
      expect(results.filter((r) => r === 'saved')).toHaveLength(1)
      expect(results.filter((r) => r === 'ITEM_PHOTOS_CHANGED')).toHaveLength(1)
    } finally {
      await Promise.all(clients.map((c) => c.end()))
    }
    await page.goto(`/intake/items/${item}#item-photos`)
    await gallery
      .locator('figure[data-default="true"]')
      .getByRole('button', { name: d.itemPhotos.remove, exact: true })
      .click()
    await expect(gallery.locator('figure')).toHaveCount(1)
    await expect(gallery.locator('figure')).toHaveAttribute(
      'data-default',
      'true',
    )
    expect((await snapshot()).revision).toBe(5)
    expect(
      (
        await f.db.query(
          'select count(*)::int as n from item_photo_revisions where item_id=$1',
          [item],
        )
      ).rows[0].n,
    ).toBe(5)
    const src = await gallery.locator('img').getAttribute('src')
    const crossStore = src!.replace(f.tenant, randomUUID())
    expect((await page.request.get(crossStore)).status()).toBe(409)
  } finally {
    await f.close()
  }
})

// Use a second loopback server with a real, newly allocated tenant ID.
// The normal application keeps the feature disabled throughout the suite.
async function startPhotoPreview(tenant: string) {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  listener.close()
  if (!address || typeof address === 'string') throw new Error('No test port')
  const origin = 'http://127.0.0.1:' + address.port
  const server = spawn(process.execPath, ['scripts/start.mjs'], {
    env: {
      ...process.env,
      KOMISIO_HOSTNAME: '127.0.0.1',
      PORT: String(address.port),
      NEXT_PUBLIC_APP_URL: origin,
      KOMISIO_INTAKE_ENABLED: 'true',
      KOMISIO_SHOPIFY_PHOTO_PREVIEW_TENANTS: tenant,
    },
    stdio: 'inherit',
  })
  return { origin, server }
}

test.describe('Opt-in Shopify preview', () => {
  test.use({ hasTouch: true })
  test('orders a subset locally and isolates each store, item and login', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180000)
    test.skip(
      !process.env.CI && !existsSync('.next/standalone/server.js'),
      'Build the standalone app for the isolated preview server',
    )
    const { email, password } = await photoAccount(page)
    const f = await p2Fixture(email)
    const { origin, server } = await startPhotoPreview(f.tenant)
    try {
      const item = await f.item('Synthetic scarf')
      const other = await f.item('Synthetic accessory')
      await f.commit()
      await expect
        .poll(() =>
          fetch(origin + '/login')
            .then((r) => r.ok)
            .catch(() => false),
        )
        .toBe(true)
      // Gallery writes must stay on the original build's configured origin.
      const photoTab = (id: string) => '/intake/items/' + id + '#item-photos'
      const visit = (id: string) => page.goto(origin + photoTab(id))
      const gallery = page.getByRole('region', {
        name: d.itemPhotos.title,
        exact: true,
      })
      const button = (name: string) =>
        gallery.getByRole('button', { name, exact: true })
      const t = d.shopifyPhotoPreview
      const open = button(t.title)
      const name = (n: number) => t.photo.replace('{n}', String(n))
      const ordered = gallery
        .getByRole('list', { name: t.order })
        .getByRole('listitem')
      const upload = async (color: string, count: number) => {
        const input = gallery.getByLabel(d.itemPhotos.add)
        await expect(input).toBeEnabled()
        await input.setInputFiles({
          name: 'sample.png',
          mimeType: 'image/png',
          buffer: await sharp({
            create: { width: 96, height: 128, channels: 3, background: color },
          })
            .png()
            .toBuffer(),
        })
        await expect(gallery.locator('figure')).toHaveCount(count)
      }
      await visit(item)
      await expect(gallery).toBeVisible()
      await expect(open).toHaveCount(0)
      await page.goto(photoTab(item))
      for (const [i, color] of [
        '#802d3c',
        '#e3c5a0',
        '#315558',
        '#6f7362',
        '#de9671',
        '#2c3457',
      ].entries())
        await upload(color, i + 1)
      const saved = () =>
        f.asActor(
          f.actor,
          async () =>
            (
              await f.db.query('select item_photo_state($1,$2) as states', [
                f.tenant,
                [item],
              ])
            ).rows[0].states[0],
        )
      const before = await saved()
      await visit(item)
      await expect(open).toBeVisible()
      const writes: string[] = []
      const observe = (r: Request) => {
        if (
          !['GET', 'HEAD'].includes(r.method()) ||
          new URL(r.url()).origin !== origin
        )
          writes.push(r.method())
      }
      page.on('request', observe)
      await open.click()
      await expect(
        gallery.locator('p').filter({ hasText: t.empty }),
      ).toBeVisible()
      for (const n of [1, 3, 4, 6]) await button(name(n)).click()
      await button(t.up + ' · ' + name(3)).press('Enter')
      await expect(ordered).toContainText([3, 1, 4, 6].map(name))
      await button(t.down + ' · ' + name(3)).press('Space')
      await button(t.makeCover + ' · ' + name(6)).click()
      await expect(ordered).toContainText([6, 1, 3, 4].map(name))
      await expect(ordered.first()).toContainText(t.cover)
      await gallery.screenshot({
        path: testInfo.outputPath('preview-wide.png'),
      })
      await page.reload()
      await page.setViewportSize({ width: 375, height: 812 })
      await open.tap()
      await expect(ordered).toContainText([6, 1, 3, 4].map(name))
      await button(t.up + ' · ' + name(4)).tap()
      await expect(ordered).toContainText([6, 1, 4, 3].map(name))
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
      // A viewport taller than the panel lets Chromium capture fixed UI correctly.
      await page.setViewportSize({ width: 375, height: 1100 })
      await gallery.screenshot({
        path: testInfo.outputPath('preview-narrow.png'),
      })
      await button(t.remove + ' · ' + name(6)).tap()
      await expect(ordered).toContainText([1, 4, 3].map(name))
      page.off('request', observe)
      expect(writes).toEqual([])
      expect(await saved()).toEqual(before)
      // A language switch must keep the selection and fit long button labels.
      const locale = (value: string) =>
        page
          .context()
          .addCookies([{ name: 'komisio-locale', value, url: origin }])
      await locale('de')
      await page.reload()
      const german = page.getByRole('region', {
        name: de.itemPhotos.title,
        exact: true,
      })
      await german
        .getByRole('button', {
          name: de.shopifyPhotoPreview.title,
          exact: true,
        })
        .tap()
      await expect(german.getByRole('listitem')).toHaveCount(3)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
      await german.screenshot({ path: testInfo.outputPath('preview-de.png') })
      await locale('sv')
      await page.setViewportSize({ width: 1280, height: 850 })
      await page.goto(photoTab(other))
      await upload('#8d795c', 1)
      await visit(other)
      await open.click()
      await expect(ordered).toHaveCount(0)
      await button(name(1)).click()
      await page.goto(photoTab(item))
      await gallery
        .locator('figure')
        .nth(2)
        .getByRole('button', { name: d.itemPhotos.remove, exact: true })
        .click()
      await expect(gallery.locator('figure')).toHaveCount(5)
      await visit(item)
      await open.click()
      await expect(ordered).toContainText([1, 3].map(name))
      await button(t.clear).click()
      await expect(ordered).toHaveCount(0)
      await button(name(1)).click()
      await button(t.back).click()
      const draftKeys = () =>
        page.evaluate(() =>
          Object.keys(sessionStorage).filter((k) =>
            k.startsWith('shopify-photo-draft-'),
          ),
        )
      expect(await draftKeys()).toHaveLength(2)
      await page.getByRole('button', { name: d.logout, exact: true }).click()
      await expect(page).toHaveURL(origin + '/login')
      expect(await draftKeys()).toHaveLength(0)
      await page.goto('/login?next=' + encodeURIComponent(photoTab(item)))
      await page.getByLabel(d.email, { exact: true }).fill(email)
      await page.getByLabel(d.password, { exact: true }).fill(password)
      await page.getByRole('button', { name: d.login, exact: true }).click()
      await page.waitForURL((url) => url.pathname !== '/login')
      await visit(item)
      await open.click()
      await expect(ordered).toHaveCount(0)
      // A replacement login can arrive without SIGNED_OUT in the old tab.
      await button(name(2)).click()
      await expect(ordered).toHaveCount(1)
      const otherTab = await page.context().newPage()
      try {
        await otherTab.goto(
          origin + '/login?next=' + encodeURIComponent(photoTab(item)),
        )
        await otherTab.getByLabel(d.email, { exact: true }).fill(email)
        await otherTab.getByLabel(d.password, { exact: true }).fill(password)
        await otherTab
          .getByRole('button', { name: d.login, exact: true })
          .click()
        await otherTab.waitForURL((url) => url.pathname !== '/login')
        await expect(ordered).toHaveCount(0)
        await expect(open).toHaveCount(0)
        await expect.poll(draftKeys).toHaveLength(0)
        await page.reload()
        await open.click()
        await expect(ordered).toHaveCount(0)
      } finally {
        await otherTab.close()
      }
      // Storage can be denied on shared devices. The open preview still works.
      await button(t.back).click()
      await page.evaluate(() => {
        Object.defineProperty(window, 'sessionStorage', {
          get() {
            throw new DOMException('Storage denied', 'SecurityError')
          },
        })
      })
      await open.click()
      await button(name(2)).click()
      await expect(ordered).toHaveCount(1)
      await expect(gallery.getByRole('alert')).toHaveText(t.volatile)
      const second = await p2Fixture(email)
      try {
        const secondItem = await second.item('Synthetic belt')
        await second.db.query('select set_active_tenant($1)', [second.tenant])
        await second.commit()
        await page.goto(photoTab(secondItem))
        await upload('#9c6755', 1)
        await visit(secondItem)
        await expect(gallery.locator('figure')).toHaveCount(1)
        await expect(open).toHaveCount(0)
        // Sign out elsewhere after leaving the gallery, then go Back.
        await second.asActor(second.actor, () =>
          second.db.query('select set_active_tenant($1)', [f.tenant]),
        )
        await visit(item)
        await open.click()
        await button(name(1)).click()
        const signOutTab = await page.context().newPage()
        try {
          await page.goto(origin + '/login')
          await signOutTab.goto(origin + photoTab(item))
          await signOutTab
            .getByRole('button', { name: d.logout, exact: true })
            .click()
          await expect(signOutTab).toHaveURL(origin + '/login')
          await page.goBack()
          await expect(page).toHaveURL(/\/login/)
          await expect(open).toHaveCount(0)
          await expect(ordered).toHaveCount(0)
        } finally {
          await signOutTab.close()
        }
      } finally {
        await second.close()
      }
    } finally {
      server.kill()
      await f.close()
    }
  })
})

test('Storefront drafts isolate public copy across desktop and mobile edits', async ({
  page,
}) => {
  test.setTimeout(180000)
  const { email } = await photoAccount(page)
  const f = await p2Fixture(email)
  const copy = d.storefront
  const desktop = { width: 1366, height: 960 }
  const phone = { width: 375, height: 812 }
  try {
    const item = await f.item('Internal fixture')
    await f.commit()
    await page.setViewportSize(desktop)
    const address = '/intake/items/' + item + '#item-storefront'
    await page.goto(address)
    const tab = page.getByRole('tab', { name: copy.tab, exact: true })
    await expect(tab).toHaveCount(0)
    await page.goto('/intake/items/' + item + '#item-photos')
    const gallery = page.getByRole('region', {
      name: d.itemPhotos.title,
      exact: true,
    })
    const buffer = await sharp({
      create: { width: 80, height: 120, channels: 3, background: '#557e7c' },
    })
      .png()
      .toBuffer()
    await gallery
      .getByLabel(d.itemPhotos.add)
      .setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer })
    await expect(gallery.locator('figure')).toHaveCount(1)
    await f.db.query(
      'insert into komisio_private.storefront_pilots(tenant_id) values($1)',
      [f.tenant],
    )
    await page.goto(address)
    await page.reload()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    const editor = page.getByRole('region', { name: copy.heading, exact: true })
    const title = editor.getByLabel(copy.title, { exact: true })
    const language = editor.getByRole('combobox', { name: copy.language })
    const save = editor.getByRole('button', { name: copy.save, exact: true })
    const preview = editor.getByRole('complementary', { name: copy.preview })
    await expect(title).toHaveValue('')
    await expect(preview).not.toContainText('Internal fixture')
    await title.fill('Ullkappa')
    await editor.getByLabel(copy.brand, { exact: true }).fill('Synthetic')
    await editor.getByLabel(copy.tags, { exact: true }).fill('ull, ull')
    await save.click()
    await expect(editor.getByRole('alert')).toHaveText(copy.invalid)
    await editor.getByLabel(copy.tags, { exact: true }).fill('ull, vinter')
    await expect(preview).toContainText('Ullkappa')
    await language.selectOption('de')
    await expect(title).toHaveAttribute('placeholder', 'Ullkappa')
    const material = editor.getByLabel(copy.material, { exact: true })
    await material.fill('x')
    await material.fill('')
    await editor
      .getByRole('button', { name: copy.inherit + ' · ' + copy.material })
      .click()
    await title.fill('Wollmantel')
    await editor
      .getByLabel(copy.alt + ' 1', { exact: true })
      .fill('Mantel von vorne')
    await expect(
      preview.getByRole('img', { name: 'Mantel von vorne' }),
    ).toBeVisible()
    await editor
      .getByLabel(copy.description, { exact: true })
      .fill('Mit zwei Taschen.')
    await editor
      .getByRole('button', { name: copy.clear + ' · ' + copy.brand })
      .click()
    await expect(preview).not.toContainText('Synthetic')
    await editor
      .getByLabel(copy.seoTitle, { exact: true })
      .fill('Mantel aus Wolle')
    await expect(preview).toContainText('Mantel aus Wolle')
    await page.route(
      '**/api/items/*/storefront',
      async (route) => {
        await route.fetch()
        await route.abort('failed')
      },
      { times: 1 },
    )
    await save.click()
    await expect(editor.getByRole('alert')).toHaveText(copy.failure)
    await editor.getByRole('button', { name: copy.retry, exact: true }).click()
    await expect(editor.getByRole('status')).toContainText(copy.saved)
    await page.reload()
    await expect(title).toHaveValue('Ullkappa')
    await expect(
      editor.getByText(copy.version + ' 1', { exact: true }),
    ).toBeVisible()
    await expect(
      preview.getByRole('img', { name: 'Mantel von vorne' }),
    ).toBeVisible()
    await expect(preview).toContainText('Wollmantel')
    await expect(preview).not.toContainText('Synthetic')
    const clean = await page.context().newPage()
    await clean.goto(address)
    const second = clean.getByRole('region', {
      name: copy.heading,
      exact: true,
    })
    const secondTitle = second.getByLabel(copy.title, { exact: true })
    const secondLang = second.getByRole('combobox', { name: copy.language })
    await secondLang.selectOption('de')
    await secondTitle.fill('Edited')
    await secondTitle.fill('Wollmantel')
    const other = await page.context().newPage()
    await other.setViewportSize(phone)
    await other.goto(address)
    const mobile = other.getByRole('region', {
      name: copy.heading,
      exact: true,
    })
    await mobile
      .getByRole('combobox', { name: copy.language })
      .selectOption('de')
    const mobileTitle = mobile.getByLabel(copy.title, { exact: true })
    await expect(mobileTitle).toHaveValue('Wollmantel')
    await mobile
      .getByRole('button', { name: copy.inherit + ' · ' + copy.brand })
      .click()
    await mobileTitle.fill('Wollmantel in Blau')
    const footer = await mobile.locator('footer').boundingBox()
    const navigation = await other.locator('.mobile-nav').boundingBox()
    expect(
      footer && navigation && footer.y + footer.height <= navigation.y,
    ).toBe(true)
    await mobile.getByRole('button', { name: copy.look }).click()
    await expect(mobile.getByRole('complementary')).toContainText(
      'Wollmantel in Blau',
    )
    await expect(mobile.getByRole('complementary')).toContainText('Synthetic')
    expect(
      await other.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await mobile.getByRole('button', { name: copy.save, exact: true }).click()
    await expect(mobile.getByRole('status')).toContainText(copy.saved)
    // An in-place refresh must not restore the reverted edit over a newer mobile save.
    await clean.getByRole('tab', { name: d.itemPhotos.title + ' (1)' }).click()
    const pictures = clean.getByRole('region', {
      name: d.itemPhotos.title,
      exact: true,
    })
    await pictures
      .getByLabel(d.itemPhotos.add)
      .setInputFiles({ name: 'second.png', mimeType: 'image/png', buffer })
    await expect(
      clean.getByRole('tab', { name: d.itemPhotos.title + ' (2)' }),
    ).toBeVisible()
    await clean.getByRole('tab', { name: copy.tab, exact: true }).click()
    await expect(secondTitle).toHaveValue('Wollmantel in Blau')
    await second.getByLabel(copy.material, { exact: true }).fill('Wolle')
    await second.getByRole('button', { name: copy.save, exact: true }).click()
    await expect(second.getByRole('status')).toContainText(copy.saved)
    await clean.reload()
    await secondLang.selectOption('de')
    await expect(secondTitle).toHaveValue('Wollmantel in Blau')
    await clean.close()
    await title.fill('Osparad text')
    await save.click()
    await expect(editor.getByRole('alert')).toHaveText(copy.conflict)
    await expect(title).toHaveValue('Osparad text')
    await other.reload()
    await mobile
      .getByRole('combobox', { name: copy.language })
      .selectOption('de')
    await expect(mobileTitle).toHaveValue('Wollmantel in Blau')
    await expect(
      mobile.getByLabel(copy.alt + ' 1', { exact: true }),
    ).toHaveValue('Mantel von vorne')
    expect(
      await other.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await f.db.query(
      'delete from komisio_private.storefront_pilots where tenant_id=$1',
      [f.tenant],
    )
    await other.reload()
    await expect(
      other.getByRole('tab', { name: copy.tab, exact: true }),
    ).toHaveCount(0)
    await other.close()
  } finally {
    await f.close()
  }
})

test('Storefront suggestions require a current selection and manual approval', async ({
  page,
}) => {
  test.setTimeout(180000)
  const { email } = await photoAccount(page)
  const f = await p2Fixture(email)
  const copy = d.storefront
  const desktop = { width: 1366, height: 960 }
  const phone = { width: 375, height: 812 }
  try {
    const item = await f.item('Internal fixture')
    await f.commit()
    await page.setViewportSize(desktop)
    const address = '/intake/items/' + item + '#item-storefront'
    await page.goto(address)
    const tab = page.getByRole('tab', { name: copy.tab, exact: true })
    await expect(tab).toHaveCount(0)
    await page.goto('/intake/items/' + item + '#item-photos')
    const gallery = page.getByRole('region', {
      name: d.itemPhotos.title,
      exact: true,
    })
    const buffer = await sharp({
      create: { width: 80, height: 120, channels: 3, background: '#557e7c' },
    })
      .png()
      .toBuffer()
    await gallery
      .getByLabel(d.itemPhotos.add)
      .setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer })
    await expect(gallery.locator('figure')).toHaveCount(1)
    await f.db.query(
      'insert into komisio_private.storefront_pilots(tenant_id) values($1)',
      [f.tenant],
    )
    await page.goto(address)
    await page.reload()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    const ui = d.suggestions
    const editor = page.getByRole('region', { name: copy.heading, exact: true })
    const open = editor.getByText(ui.heading, { exact: true })
    await expect(open).toHaveCount(0)
    await f.db.query(
      'update komisio_private.storefront_pilots set suggestions=true where tenant_id=$1',
      [f.tenant],
    )
    await page.reload()
    await open.click()
    const title = editor.getByLabel(copy.title, { exact: true })
    const photo = editor.getByRole('checkbox', { name: copy.photos + ' 1' })
    const generate = editor.getByRole('button', { name: ui.generate })
    const apply = editor.getByRole('button', { name: ui.apply })
    const omit = editor.getByLabel(ui.omit)
    await expect(generate).toBeDisabled()
    let calls = 0
    let checks = 0
    let latest = ''
    await page.route('**/api/items/*/storefront', async (route) => {
      const cmd = route.request().postDataJSON()
      if (!cmd.operation) return route.continue()
      expect(cmd.selection.photoIds).toHaveLength(1)
      expect(cmd.selection.facts).toEqual([])
      const requestId = cmd.requestId
      if (cmd.operation === 'check') {
        expect(requestId).toBe(latest)
        checks++
        if (checks === 1)
          return route.fulfill({
            status: 409,
            json: { error: 'STOREFRONT_CHANGED' },
          })
        return route.fulfill({ json: { requestId } })
      }
      calls++
      latest = requestId
      if (calls === 1)
        return route.fulfill({
          status: 409,
          json: { error: 'AI_CREDITS_EXHAUSTED' },
        })
      return route.fulfill({
        json: {
          requestId,
          proposal: {
            needsMaterial: true,
            fields: { title: 'Kappa', description: 'Blå' },
            issues: [
              { key: 'color', values: ['Blå', 'Grön'] },
              { key: 'pattern', values: [] },
            ],
          },
        },
      })
    })
    await photo.check()
    await generate.click()
    await expect(editor.getByRole('alert')).toHaveText(ui.credits)
    await expect(title).toBeEditable()
    await generate.click()
    await expect(editor).toContainText(ui.uncertain)
    await expect(editor).toContainText(ui.conflict)
    await expect(apply).toBeDisabled()
    await expect(title).toHaveValue('')
    await omit.check()
    await expect(apply).toBeEnabled()
    await photo.uncheck()
    await expect(apply).toHaveCount(0)
    await photo.check()
    await generate.click()
    await expect(omit).not.toBeChecked()
    await omit.check()
    await apply.click()
    await expect(editor.getByRole('alert')).toHaveText(ui.changed)
    await expect(title).toHaveValue('')
    await page.setViewportSize(phone)
    await generate.click()
    await omit.check()
    await editor
      .getByRole('checkbox', { name: copy.description + ' Blå' })
      .uncheck()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await apply.click()
    await expect(title).toHaveValue('Kappa')
    await expect(
      editor.getByLabel(copy.description, { exact: true }),
    ).toHaveValue('')
    await expect(editor.getByRole('status')).toContainText(copy.dirty)
    await title.fill('Kappa i blått')
    await editor.getByRole('button', { name: copy.save, exact: true }).click()
    await expect(editor.getByRole('status')).toContainText(copy.saved)
    await page.reload()
    await expect(title).toHaveValue('Kappa i blått')
    expect(calls).toBe(4)
    expect(checks).toBe(2)
  } finally {
    await f.close()
  }
})

test('Storefront listing compares safely and requires fresh explicit choices on desktop and phone', async ({
  page,
}) => {
  test.setTimeout(180000)
  const { email } = await photoAccount(page)
  const f = await p2Fixture(email)
  const copy = d.storefront,
    ui = d.listingSync
  try {
    const item = await f.item('Internal fixture')
    await f.commit()
    await f.db.query(
      'insert into komisio_private.storefront_pilots(tenant_id) values($1)',
      [f.tenant],
    )
    await page.setViewportSize({ width: 1366, height: 960 })
    await page.goto('/intake/items/' + item + '#item-storefront')
    const editor = page.getByRole('region', { name: copy.heading, exact: true })
    const title = editor.getByLabel(copy.title, { exact: true })
    await title.fill('Kappa')
    await editor.getByLabel(copy.description, { exact: true }).fill('Blå')
    await editor.getByRole('button', { name: copy.save, exact: true }).click()
    await expect(editor.getByRole('status')).toContainText(copy.saved)
    const panel = editor.getByRole('region', { name: ui.heading })
    await expect(panel).toHaveCount(0)
    await f.db.query(
      "update komisio_private.storefront_pilots set listing_language='sv' where tenant_id=$1",
      [f.tenant],
    )
    await page.reload()
    const compare = panel.getByRole('button', { name: ui.compare })
    const confirm = panel.getByRole('button', { name: ui.apply })
    // With the pilot enabled but no verified link the real route refuses dispatch.
    await compare.click()
    await expect(panel.getByRole('alert')).toBeVisible()
    let writes = 0,
      reads = 0
    await page.route('**/api/items/*/storefront/shopify', async (route) => {
      const cmd = route.request().postDataJSON()
      expect(cmd.language).toBe('sv')
      expect(cmd.version).toBe(1)
      if (cmd.action === 'review') {
        reads++
        return route.fulfill({
          json: {
            review: 'a'.repeat(64),
            rows: [
              {
                field: 'title',
                current: 'Extern',
                proposed: 'Kappa',
                conflict: true,
                locked: false,
              },
              {
                field: 'description',
                current: '<em>Text</em>',
                proposed: '<p>Blå</p>',
                conflict: true,
                locked: false,
              },
            ],
          },
        })
      }
      expect(cmd.choices).toEqual({ title: 'write', description: 'keep' })
      writes++
      if (writes === 1)
        return route.fulfill({
          status: 409,
          json: { error: 'SHOPIFY_LISTING_CHANGED' },
        })
      return route.fulfill({ json: { review: 'b'.repeat(64), rows: [] } })
    })
    const select = async () => {
      await compare.click()
      await expect(confirm).toBeDisabled()
      await expect(
        panel.getByText('<em>Text</em>', { exact: true }),
      ).toBeVisible()
      await expect(panel.locator('em')).toHaveCount(0)
      await expect(panel.getByText(ui.conflict)).toHaveCount(2)
      await panel
        .getByRole('group', { name: copy.title, exact: true })
        .getByRole('radio', { name: ui.write })
        .check()
      await panel
        .getByRole('group', { name: copy.description, exact: true })
        .getByRole('radio', { name: ui.keep })
        .check()
    }
    await select()
    const labels = panel.locator('fieldset').first().locator('label')
    const first = await labels.first().boundingBox(),
      second = await labels.last().boundingBox()
    expect(first && second && first.x < second.x && first.y === second.y).toBe(
      true,
    )
    await title.fill('Opublicerad ändring')
    await expect(confirm).toHaveCount(0)
    await title.fill('Kappa')
    await select()
    await confirm.click()
    await expect(panel.getByRole('alert')).toHaveText(ui.changed)
    await expect(confirm).toHaveCount(0)
    await page.setViewportSize({ width: 375, height: 812 })
    await select()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await confirm.click()
    await expect(panel.getByRole('status')).toHaveText(ui.done)
    await expect(title).toHaveValue('Kappa')
    expect(reads).toBe(3)
    expect(writes).toBe(2)
  } finally {
    await f.close()
  }
})

test('Storefront queue measures matched draft handling and isolates mixed results', async ({
  page,
}) => {
  test.setTimeout(240000)
  const { email } = await photoAccount(page)
  const f = await p2Fixture(email)
  const q = d.listingQueue,
    ui = d.listingSync,
    fields = d.storefront
  const samples = 7
  const fixtures = new Map<string, { title: string; description: string }>()
  const manual: number[] = [],
    queued: number[] = []
  const manualOutput = new Set<string>(),
    queueOutput = new Set<string>()
  const session = new Map<string, string>()
  const review = 'b'.repeat(64)
  const location = '/intake/integrations?provider=shopify'
  const area = page.getByRole('region', { name: q.heading, exact: true })
  const choices = { title: 'write', description: 'write' }
  const median = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  try {
    for (let n = 1; n <= samples; n++)
      fixtures.set(await f.item('Internal fixture ' + n), {
        title: 'Kappa ' + n,
        description: 'Blå ullkappa med två fickor, modell ' + n,
      })
    await f.commit()
    await f.db.query(
      "insert into komisio_private.storefront_pilots(tenant_id,listing_language) values($1,'sv')",
      [f.tenant],
    )
    await page.goto(location)
    await expect(page.getByTestId('integration-shopify')).toBeVisible()
    await expect(area).toHaveCount(0)
    const rows = (id: string) => [
      {
        field: 'title',
        current: 'Initial',
        proposed: fixtures.get(id)!.title,
        locked: false,
        conflict: true,
      },
      {
        field: 'description',
        current: '',
        proposed: '<p>' + fixtures.get(id)!.description + '</p>',
        locked: false,
        conflict: false,
      },
    ]
    await page.route('**/api/items/*/storefront/shopify', async (route) => {
      const cmd = route.request().postDataJSON()
      if (cmd.action === 'review')
        return route.fulfill({ json: { review, rows: rows(cmd.itemId) } })
      expect(cmd.choices).toEqual(choices)
      expect(cmd.review).toBe(review)
      manualOutput.add(cmd.itemId)
      return route.fulfill({ json: { review, rows: [] } })
    })
    // Both intervals start on the loaded page and end on a visible result.
    // Time real manual entry and saving vs reviewing an already saved draft.
    for (const [id, fixture] of fixtures) {
      await page.goto('/intake/items/' + id + '#item-storefront')
      const editor = page.getByRole('region', {
        name: fields.heading,
        exact: true,
      })
      const title = editor.getByLabel(fields.title, { exact: true })
      await expect(title).toBeVisible()
      const t = performance.now()
      await title.fill(fixture.title)
      await editor
        .getByLabel(fields.description, { exact: true })
        .fill(fixture.description)
      await editor
        .getByRole('button', { name: fields.save, exact: true })
        .click()
      await expect(editor.getByRole('status')).toContainText(fields.saved)
      const panel = editor.getByRole('region', { name: ui.heading })
      await panel.getByRole('button', { name: ui.compare }).click()
      const options = panel.getByRole('radio', { name: ui.write })
      await options.nth(0).check()
      await options.nth(1).check()
      const apply = panel.getByRole('button', { name: ui.apply })
      await apply.click()
      await expect(panel.getByRole('status')).toHaveText(ui.done)
      manual.push(performance.now() - t)
    }
    await f.db.query(
      'update komisio_private.storefront_pilots set queue_enabled=true where tenant_id=$1',
      [f.tenant],
    )
    await page.goto(location)
    await expect(area.getByRole('article')).toHaveCount(samples)
    const filter = area.getByLabel(q.filter)
    await filter.selectOption('approved')
    await expect(area.getByText(q.empty)).toBeVisible()
    await filter.selectOption('waiting')
    await expect(area.getByRole('article')).toHaveCount(samples)
    const first = area.getByRole('article').first()
    await first.getByRole('button', { name: ui.compare }).click()
    await expect(area.getByRole('alert')).toBeVisible()
    let mixed = false
    let hold: Promise<void> | null = null
    const attempts: string[] = []
    await page.route('**/api/intake/shopify-queue', async (route) => {
      const cmd = route.request().postDataJSON()
      const id = cmd.itemId
      expect(cmd.tenantId).toBe(f.tenant)
      if (cmd.action === 'page') return route.continue()
      expect(fixtures.has(id)).toBe(true)
      if (cmd.action === 'compare') {
        expect(cmd.version).toBe(1)
        return route.fulfill({ json: { review, rows: rows(id) } })
      }
      let state = 'approved'
      if (cmd.action === 'approve') {
        expect(cmd.review).toBe(review)
        expect(cmd.choices).toEqual(choices)
      } else if (cmd.action === 'cancel') {
        state = 'cancelled'
      } else {
        expect(cmd.action).toBe('run')
        expect(['approved', 'retry']).toContain(session.get(id))
        if (mixed) attempts.push(id)
        // Another tab cancelled this approval. Exercise the real pre-claim response.
        if (mixed && attempts.length === 1) return route.continue()
        if (hold) await hold
        state = mixed && attempts.length === 2 ? 'retry' : 'done'
        if (!mixed) queueOutput.add(id)
      }
      session.set(id, state)
      return route.fulfill({
        json: {
          state,
          reason: state === 'held' ? 'changed' : null,
          step: cmd.step + 1,
        },
      })
    })
    const approve = async (index: number) => {
      const article = area.getByRole('article').nth(index)
      const button = article.getByRole('button', { name: q.approve })
      const t = performance.now()
      await article.getByRole('button', { name: ui.compare }).click()
      await expect(button).toBeDisabled()
      const options = article.getByRole('radio', { name: ui.write })
      await options.nth(0).check()
      await options.nth(1).check()
      await button.click()
      await expect(article.getByText(q.approved, { exact: true })).toBeVisible()
      return performance.now() - t
    }
    for (let i = 0; i < samples; i++) queued.push(await approve(i))
    const run = area.getByRole('button', { name: new RegExp('^' + q.run) })
    const t = performance.now()
    await area.getByLabel(q.select).check()
    await run.click()
    await expect(
      area.getByRole('article').getByText(q.done, { exact: true }),
    ).toHaveCount(samples)
    const dispatch = (performance.now() - t) / samples
    const baseline = median(manual),
      batch = median(queued) + dispatch
    expect(manualOutput).toEqual(new Set(fixtures.keys()))
    expect(queueOutput).toEqual(manualOutput)
    console.log(
      'Queue benchmark',
      JSON.stringify({
        samples,
        baselineMs: Math.round(baseline),
        batchMs: Math.round(batch),
        reductionPct: Math.round((1 - batch / baseline) * 100),
        verifiedChoices: samples * 2,
      }),
    )
    mixed = true
    await page.setViewportSize({ width: 375, height: 812 })
    await approve(0)
    await first.getByRole('button', { name: q.cancel }).click()
    await expect(first.getByText(q.cancelled)).toBeVisible()
    await approve(0)
    await approve(1)
    await approve(2)
    await area.getByLabel(q.select).check()
    await run.click()
    await expect(
      area.getByRole('article').getByText(q.retry, { exact: true }),
    ).toHaveCount(1)
    expect(attempts).toHaveLength(2)
    await expect(first.getByText(q.changed)).toBeVisible()
    await area.getByLabel(q.select).check()
    await run.click()
    await expect(
      area.getByRole('article').getByText(q.done, { exact: true }),
    ).toHaveCount(samples - 1)
    expect(attempts).toHaveLength(4)
    expect(attempts[2]).toBe(attempts[1])
    expect(new Set(attempts).size).toBe(3)
    await page.setViewportSize({ width: 1366, height: 960 })
    await approve(0)
    await approve(1)
    let release!: () => void
    hold = new Promise<void>((resolve) => {
      release = resolve
    })
    try {
      await area.getByLabel(q.select).check()
      await run.click()
      await area.getByRole('button', { name: q.stop }).click()
    } finally {
      release()
    }
    await expect(run).toBeEnabled()
    await expect(
      area.getByRole('article').getByText(q.approved, { exact: true }),
    ).toHaveCount(1)
    expect(attempts).toHaveLength(5)
    await page.setViewportSize({ width: 375, height: 812 })
    expect(await area.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(
      true,
    )
  } finally {
    await f.close()
  }
})
