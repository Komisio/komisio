import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { verifyChallenge } from '../../lib/platform/auth-turnstile'
import { confirmEmail } from '../helpers/account'
import { localTestUrl } from '../helpers/local-services'
import sv from '../../messages/sv.json' with { type: 'json' }

const script = 'https://challenges.cloudflare.com/turnstile/v0/api.js*'
const configured =
  process.env.KOMISIO_TURNSTILE_SITE_KEY === 'synthetic-browser-widget'

test('login never loads the challenge and self-hosted auth is opt-in', async ({
  page,
}) => {
  const requests: string[] = []
  await page.route(script, (route) => {
    requests.push(route.request().url())
    return route.abort()
  })
  for (const path of configured
    ? ['/login']
    : ['/login', '/register', '/reset-password']) {
    await page.goto(path)
    await expect(
      page.locator('form button[type=submit], form .btn-primary').last(),
    ).toBeEnabled()
    await expect(
      page.locator('script[src*="challenges.cloudflare.com"]'),
    ).toHaveCount(0)
  }
  expect(requests).toEqual([])
})

if (configured)
  test('protected local registration and recovery retry safely and preserve PKCE', async ({
    page,
    baseURL,
  }) => {
    expect(baseURL).toBe('http://127.0.0.1:3000')
    const mailUrl = localTestUrl('TEST_MAIL_URL', 'http://127.0.0.1:54324')
    const email = 'guard-' + randomUUID() + '@example.test'
    const password = 'K!' + randomUUID()
    const actions: string[] = []
    // Exercise the real decision code with a local provider double. No test
    // switch in the production verifier or network traffic to Cloudflare.
    let blocked = true
    await page.route(script, async (route) => {
      if (blocked) {
        blocked = false
        return route.abort()
      }
      await route.fulfill({
        contentType: 'text/javascript',
        body: `
      window.turnstile={
        render(node,options){
          const b=document.createElement('button')
          b.type='button'
          b.dataset.testTurnstile='1'
          b.textContent='Verify '+ options.action
          b.onclick=()=>options.callback(crypto.randomUUID())
          node.appendChild(b)
          return 'widget'
        },
        remove(){document.querySelector('[data-test-turnstile]')?.remove()}
      }
    `,
      })
    })
    await page.route('**/api/auth/turnstile', async (route) => {
      const data = route.request().postDataJSON()
      expect(Object.keys(data).sort()).toEqual(['action', 'email', 'token'])
      actions.push(data.action)
      const result = await verifyChallenge(
        new Request(route.request().url(), {
          method: 'POST',
          headers: { origin: baseURL! },
          body: JSON.stringify(data),
        }),
        {
          NEXT_PUBLIC_APP_URL: baseURL,
          KOMISIO_AUTH_EMAIL_HOOK_ENABLED: 'true',
          KOMISIO_AUTH_EMAIL_HOOK_SECRET:
            'v1,whsec_' + Buffer.alloc(32, 7).toString('base64'),
          KOMISIO_TURNSTILE_SITE_KEY: 'synthetic-browser-widget',
          KOMISIO_TURNSTILE_SECRET_KEY: 'synthetic',
        },
        async () =>
          Response.json({
            success: actions.length !== 1,
            hostname: '127.0.0.1',
            action: data.action,
          }),
      )
      await route.fulfill({ status: result.status, json: await result.json() })
    })
    const inbox = async () => {
      const result = await (
        await page.request.get(mailUrl + '/api/v1/messages')
      ).json()
      return result.messages.filter((m: { To: { Address: string }[] }) =>
        m.To.some((t) => t.Address === email),
      )
    }
    const auth = localTestUrl(
      'NEXT_PUBLIC_SUPABASE_URL',
      'http://127.0.0.1:54321',
    )
    const direct = (action: 'signup' | 'recover') =>
      page.request.post(auth + '/auth/v1/' + action, {
        headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY! },
        data: action === 'signup' ? { email, password } : { email },
      })
    // The local Auth service must reject unsigned requests even when the
    // browser form is absent. A later real signup must still be possible.
    expect((await direct('signup')).ok()).toBe(false)
    expect(await inbox()).toHaveLength(0)
    await page.goto('/register')
    const submit = page.getByRole('button', { name: sv.register, exact: true })
    await expect(submit).toBeDisabled()
    await page.getByLabel(sv.email, { exact: true }).fill(email)
    await page.getByLabel(sv.password, { exact: true }).fill(password)
    await page.getByRole('button', { name: sv.retry, exact: true }).click()
    const solve = page.getByRole('button', { name: 'Verify signup' })
    await solve.click()
    await submit.click()
    await expect(page.getByText(sv.verificationFailed)).toBeVisible()
    await expect(submit).toBeDisabled()
    expect(await inbox()).toHaveLength(0)
    await solve.click()
    await submit.click()
    const resend = page.getByRole('button', { name: sv.resend, exact: true })
    await expect(resend).toBeDisabled()
    await solve.click()
    await expect(resend).toBeEnabled()
    await confirmEmail(page, email)
    await expect(page).toHaveURL(/\/onboarding$/)
    await page.goto('/account')
    await page.getByRole('button', { name: 'Logga ut', exact: true }).click()
    await expect(page).toHaveURL(/\/login/)
    expect((await direct('recover')).ok()).toBe(false)
    expect(await inbox()).toHaveLength(1)
    await page.goto('/reset-password')
    const reset = page.getByRole('button', { name: sv.sendReset, exact: true })
    await expect(reset).toBeDisabled()
    await page.getByLabel(sv.email, { exact: true }).fill(email)
    await page.getByRole('button', { name: 'Verify recovery' }).click()
    await reset.click()
    await expect(page.getByText(sv.resetSent, { exact: true })).toBeVisible()
    await confirmEmail(page, email, sv.authEmail.recovery.subject)
    await expect(page).toHaveURL(/\/update-password/)
    expect(actions).toEqual(['signup', 'signup', 'recovery'])
    expect(await inbox()).toHaveLength(2)
  })
