import { test, expect } from '@playwright/test'
import { createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Dictionary } from '../../lib/i18n'
import { register, confirmEmail } from '../helpers/account'
import { p2Fixture } from '../helpers/p2-fixture'
import d from '../../messages/sv.json' with { type: 'json' }

const locales = ['sv', 'en', 'no', 'dk', 'fi', 'de', 'es', 'it'] as const
const dictionary = (locale: string): Dictionary =>
  JSON.parse(
    readFileSync(
      new URL(`../../messages/${locale}.json`, import.meta.url),
      'utf8',
    ),
  )

test('default and seller auth explain the right account in every language', async ({
  page,
  context,
}, info) => {
  for (const locale of locales) {
    await context.addCookies([
      { name: 'komisio-locale', value: locale, url: 'http://127.0.0.1:3000' },
    ])
    const t = dictionary(locale)
    for (const seller of [false, true]) {
      const destination = seller ? '/seller' : '/'
      await page.goto('/login?next=' + encodeURIComponent(destination))
      await expect(page.locator('.auth-form')).toContainText(
        seller ? t.sellerAuth.loginIntro : t.loginIntro,
      )
      await expect(page.locator('.auth-footer')).toContainText(
        seller ? t.sellerAuth.noAccount : t.storeAccountPrompt,
      )
      await expect(page.locator('.auth-seller-hint')).toHaveCount(
        seller ? 0 : 1,
      )
      if (!seller)
        await expect(page.locator('.auth-seller-hint')).toHaveText(
          t.sellerLinkHint,
        )
      await expect(page.locator('.auth-story')).toContainText(
        seller ? t.sellerAuth.headline : t.tagline,
      )
      if (seller)
        await expect(page.locator('.auth-layout')).not.toContainText(t.help)
      const signup = page.getByRole('link', { name: t.register, exact: true })
      await expect(signup).toHaveAttribute(
        'href',
        '/register?next=' + encodeURIComponent(destination),
      )
      if (locale === 'sv') {
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 950 })
          if (width === 1280)
            await expect(page.locator('.auth-story')).toBeVisible()
          else await expect(page.locator('.auth-story')).toBeHidden()
          await page.evaluate(() => document.fonts.ready)
          await page.screenshot({
            path: info.outputPath(
              `${seller ? 'seller' : 'default'}-login-${width}.png`,
            ),
            fullPage: true,
          })
        }
      }
      await signup.click()
      await expect(page.locator('.auth-form')).toContainText(
        seller ? t.sellerAuth.registerIntro : t.registerIntro,
      )
      await expect(
        page.getByRole('link', { name: t.login, exact: true }),
      ).toHaveAttribute(
        'href',
        '/login?next=' + encodeURIComponent(destination),
      )
      if (seller)
        await expect(page.locator('.auth-layout')).not.toContainText(
          t.registerIntro,
        )
      if (locale === 'sv') {
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 950 })
          if (width === 1280)
            await expect(page.locator('.auth-story')).toBeVisible()
          else await expect(page.locator('.auth-story')).toBeHidden()
          await page.evaluate(() => document.fonts.ready)
          await page.screenshot({
            path: info.outputPath(
              `${seller ? 'seller' : 'default'}-register-${width}.png`,
            ),
            fullPage: true,
          })
        }
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
    }
  }
})

test('unsafe destinations stay neutral and staff invitations retain their copy', async ({
  page,
}) => {
  for (const destination of [
    '//evil.test/seller',
    '/seller/../login',
    '/seller?next=https://evil.test',
    'https://evil.test/seller',
  ]) {
    await page.goto('/login?next=' + encodeURIComponent(destination))
    await expect(page.locator('.auth-form')).toContainText(d.loginIntro)
    await expect(
      page.getByRole('link', { name: d.register, exact: true }),
    ).toHaveAttribute('href', '/register?next=%2F')
  }
  const invite = '/invite/' + 'a'.repeat(64)
  await page.goto('/login?next=' + encodeURIComponent(invite))
  await expect(
    page.getByText(d.invitedLoginIntro, { exact: true }),
  ).toBeVisible()
  await expect(page.locator('.auth-footer')).toContainText(d.noAccount)
  await page.getByRole('link', { name: d.register, exact: true }).click()
  await expect(
    page.getByText(d.invitedRegisterIntro, { exact: true }),
  ).toBeVisible()
})

test('default signup and login return a store owner to the store', async ({
  page,
}) => {
  const email = `auth-owner-${randomUUID()}@example.test`
  const password = `K!${randomUUID()}`
  await register(page, email, password)
  await page
    .getByLabel('Butikens namn', { exact: true })
    .fill('Synthetic auth store')
  await page
    .getByRole('button', { name: 'Skapa min butik', exact: true })
    .click()
  await expect(page.locator('.app-shell')).toBeVisible()
  await page.goto('/account')
  await page.getByRole('button', { name: d.logout, exact: true }).click()
  await page.goto('/login')
  await page.getByLabel(d.email, { exact: true }).fill(email)
  await page.getByLabel(d.password, { exact: true }).fill(password)
  await page.getByRole('button', { name: d.login, exact: true }).click()
  await expect(page.locator('.app-shell')).toBeVisible()
})

function totp(secret: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bits = secret
    .replace(/=+$/, '')
    .toUpperCase()
    .split('')
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0'))
    .join('')
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const digest = createHmac('sha1', key).update(counter).digest()
  const offset = digest[19] & 15
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000)
    .toString()
    .padStart(6, '0')
}

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
function sellerFixture() {
  const email = `auth-seller-${randomUUID()}@example.test`
  const password = `K!${randomUUID()}`
  return { email, password }
}
test('a cancelled extra device leaves the original intact and a verified backup keeps the destination', async ({
  page,
}) => {
  const { email, password } = sellerFixture()
  await register(page, email, password, '/seller')
  await page.goto('/account')
  async function setup(label: string) {
    const response = page.waitForResponse(
      (r) =>
        r.url().endsWith('/auth/v1/factors') && r.request().method() === 'POST',
    )
    await page.getByRole('button', { name: label, exact: true }).click()
    return (await (await response).json()).totp.secret as string
  }
  const code = page.getByLabel(d.mfaCode, { exact: true })
  async function verify(secret: string) {
    await code.fill(totp(secret))
    await page.getByRole('button', { name: d.mfaVerify, exact: true }).click()
  }
  const primary = await setup(d.mfaEnable)
  await verify(primary)
  await expect(page.getByText(d.mfaEnabled, { exact: true })).toBeVisible()
  await setup(d.mfaAdd)
  await page.getByRole('button', { name: d.cancel, exact: true }).click()
  await expect(page.getByText(d.mfaEnabled, { exact: true })).toBeVisible()
  const expired = await setup(d.mfaAdd)
  await expect(page.locator('img.qr')).toBeVisible()
  const userPath = '**/auth/v1/user'
  await page.route(userPath, async (route) => {
    const response = await route.fetch()
    const user = await response.json()
    user.factors = user.factors.filter(
      (f: { status: string }) => f.status === 'verified',
    )
    await route.fulfill({ response, json: user })
  })
  await verify(expired)
  await expect(page.getByText(d.authError, { exact: true })).toBeVisible()
  await expect(page.locator('img.qr')).toHaveCount(0)
  await page.unroute(userPath)
  const backup = await setup(d.mfaAdd)
  await verify(backup)
  await expect(page.getByText(d.mfaMultiple, { exact: true })).toBeVisible()
  for (const [index, secret] of [
    [1, backup],
    [0, primary],
  ] as const) {
    await page.goto('/account')
    await page.getByRole('button', { name: d.logout, exact: true }).click()
    await page.waitForURL(/\/login/)
    await page.goto('/login?next=%2Fseller')
    await page.getByLabel(d.email, { exact: true }).fill(email)
    await page.getByLabel(d.password, { exact: true }).fill(password)
    await page.getByRole('button', { name: d.login, exact: true }).click()
    const choice = page.getByLabel(d.mfaChoose, { exact: true })
    await expect(choice.locator('option')).toHaveCount(2)
    await code.fill('1')
    await choice.selectOption({ index: 1 })
    await expect(code).toHaveValue('')
    await choice.selectOption({ index })
    if (index === 1) {
      await page.route(userPath, async (route) => {
        const response = await route.fetch()
        const user = await response.json()
        await route.fulfill({ response, json: { ...user, factors: [] } })
      })
      await verify(secret)
      await expect(page.getByText(d.authError, { exact: true })).toBeVisible()
      await page.unroute(userPath)
      await expect(page).toHaveURL(/\/mfa/)
    }
    await verify(secret)
    await expect(page).toHaveURL(/\/seller$/)
  }
  await page.goto('/account')
  await page.getByRole('button', { name: d.logout, exact: true }).click()
  await page.waitForURL(/\/login/)
  await page.goto('/reset-password')
  await page.getByLabel(d.email, { exact: true }).fill(email)
  await page.getByRole('button', { name: d.sendReset, exact: true }).click()
  await expect(page.getByText(d.resetSent, { exact: true })).toBeVisible()
  await confirmEmail(page, email, d.authEmail.recovery.subject)
  await expect(page).toHaveURL(/\/mfa/)
  await page.getByLabel(d.mfaChoose, { exact: true }).selectOption({ index: 1 })
  await verify(backup)
  await expect(page).toHaveURL(/\/update-password/)
})

test('a selected operator keeps access with a verified device and needs recovery if all devices are lost', async ({
  page,
  baseURL,
}) => {
  const { email, password } = sellerFixture()
  await register(page, email, password)
  const fixture = await p2Fixture(email)
  try {
    await fixture.commit()
    await page.goto('/account')
    for (const name of [d.mfaEnable, d.mfaAdd]) {
      const response = page.waitForResponse(
        (r) =>
          r.url().endsWith('/auth/v1/factors') &&
          r.request().method() === 'POST',
      )
      await page.getByRole('button', { name, exact: true }).click()
      const enrolled = await (await response).json()
      await page
        .getByLabel(d.mfaCode, { exact: true })
        .fill(totp(enrolled.totp.secret))
      await page.getByRole('button', { name: d.mfaVerify, exact: true }).click()
      await expect(
        page.getByText(name === d.mfaAdd ? d.mfaMultiple : d.mfaEnabled, {
          exact: true,
        }),
      ).toBeVisible()
    }
    await fixture.db.query(
      "insert into komisio_private.operator_assurance(tenant_id,user_id,notified_at,recovery_checked_at) values ($1,$2,now()-interval '2 days',now()-interval '1 day')",
      [fixture.tenant, fixture.actor],
    )
    await page.reload()
    await expect(page.getByText(d.mfaMultiple, { exact: true })).toBeVisible()
    await fixture.db.query('delete from auth.mfa_factors where user_id=$1', [
      fixture.actor,
    ])
    const denied = await page.request.post('/api/platform', {
      headers: { Origin: new URL(baseURL!).origin },
      data: { action: 'profile', name: 'Fixture', locale: 'sv' },
    })
    expect(denied.status()).toBe(403)
    await page.goto('/account')
    await expect(page).toHaveURL(/\/mfa/)
    await expect(page.getByText(d.mfaRecovery, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: d.logout, exact: true }).click()
    await expect(page).toHaveURL(/\/login/)
  } finally {
    await fixture.close()
  }
})

test('seller signup, email verification and MFA login retain the portal destination', async ({
  page,
}) => {
  const { email, password } = sellerFixture()
  await register(page, email, password, '/seller')
  await expect(page).toHaveURL(/\/seller$/)
  await page.goto('/account')
  const enrolled = page.waitForResponse(
    (r) =>
      r.url().includes('/auth/v1/factors') && r.request().method() === 'POST',
  )
  await page.getByRole('button', { name: d.mfaEnable, exact: true }).click()
  const factor = await (await enrolled).json()
  await page
    .getByLabel(d.mfaCode, { exact: true })
    .fill(totp(factor.totp.secret))
  await page.getByRole('button', { name: d.mfaVerify, exact: true }).click()
  await expect(page.getByText(d.mfaEnabled, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: d.logout, exact: true }).click()
  await page.goto('/login?next=%2Fseller')
  await expect(
    page.getByText(d.sellerAuth.loginIntro, { exact: true }),
  ).toBeVisible()
  await page.getByLabel(d.email, { exact: true }).fill(email)
  await page.getByLabel(d.password, { exact: true }).fill(password)
  await page.getByRole('button', { name: d.login, exact: true }).click()
  await expect(page).toHaveURL(/\/mfa\?next=%2Fseller$/)
  await page
    .getByLabel(d.mfaCode, { exact: true })
    .fill(totp(factor.totp.secret))
  await page.getByRole('button', { name: d.mfaVerify, exact: true }).click()
  await expect(page).toHaveURL(/\/seller$/)
})
