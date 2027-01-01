import { timingSafeEqual } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { emailLocale, emailTemplate } from '../communications/locale'
import { sendStoreEmail } from '../platform/store-email'

type Env = Record<string, string | undefined>
const envelope = z.strictObject({
  messageId: z.uuid(),
  to: z.email().max(254),
  storeName: z.string().min(1).max(120),
  pending: z.int().positive(),
  locale: z.string().nullable(),
})

// A committed claim authorizes one transport call. The scheduled path
// drains overflow one store at a time, rechecking live state on every call.
export async function deliverRegistrationNotices(
  client: SupabaseClient,
  registration: string | null,
  env: Env,
) {
  const origin = new URL(env.NEXT_PUBLIC_APP_URL ?? '')
  if (
    origin.protocol !== 'https:' &&
    !(
      origin.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(origin.hostname)
    )
  )
    throw new Error('INVALID_ORIGIN')
  const destination = new URL('/auth/landing', origin.origin)
  destination.searchParams.set('next', '/intake/sellers/registrations')
  const link = destination.href
  let attempted = 0,
    failed = 0
  const until = Date.now() + 150_000
  while (attempted < (registration === null ? 10 : 1) && Date.now() < until) {
    const result = await client.rpc('claim_registration_notice', {
      p_registration: registration,
    })
    if (result.error) throw new Error('CLAIM_FAILED')
    if (result.data === null) break
    const mail = envelope.parse(result.data)
    const { copy } = emailTemplate(
      emailLocale(undefined, mail.locale),
      (d) => d.selfRegistration.notice,
    )
    const name = mail.storeName.replace(/[\r\n]/g, ' ')
    const text = copy.body.replace(/\{(store|count)\}/g, (_, key) =>
      key === 'store' ? name : String(mail.pending),
    )
    const sent = await sendStoreEmail(
      {
        messageId: mail.messageId,
        to: mail.to,
        subject: copy.subject,
        text: text + '\n\n' + link,
        senderName: name,
        replyTo: mail.to,
      },
      env,
    )
    attempted++
    if (sent.status !== 'sent') failed++
    if (sent.cooldown) break
  }
  return { attempted, failed }
}

async function run(registration: string | null, env: Env) {
  const email = env.KOMISIO_REGISTRATION_NOTICES_EMAIL,
    password = env.KOMISIO_REGISTRATION_NOTICES_PASSWORD
  const url = env.NEXT_PUBLIC_SUPABASE_URL,
    key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (
    env.KOMISIO_INTAKE_ENABLED !== 'true' ||
    !email ||
    !password ||
    !url ||
    !key ||
    (env.SELLER_EMAIL_DELIVERY ?? env.INVITATION_EMAIL_DELIVERY) !== 'resend' ||
    !env.RESEND_API_KEY
  )
    return null
  const client = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: (input, init) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(12000) }),
    },
  })
  const signed = await client.auth.signInWithPassword({ email, password })
  if (signed.error) throw new Error('AUTH_FAILED')
  try {
    return await deliverRegistrationNotices(client, registration, env)
  } finally {
    const result = await client.auth.signOut({ scope: 'local' })
    if (result.error) throw new Error('SIGN_OUT_FAILED')
  }
}

export async function notifyRegistration(registration: string) {
  const result = await run(z.uuid().parse(registration), process.env)
  if (result?.failed) throw new Error('DELIVERY_FAILED')
}

export async function handleRegistrationNotices(
  request: Request,
  env: Env = process.env,
) {
  const reply = (status: number, body: object) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
  const secret = env.CRON_SECRET
  if (!secret || secret.length < 16) return reply(404, { error: 'NOT_FOUND' })
  const expected = Buffer.from('Bearer ' + secret),
    actual = Buffer.from(request.headers.get('authorization') ?? '')
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return reply(401, { error: 'AUTH_REQUIRED' })
  try {
    const result = await run(null, env)
    if (!result) return reply(200, { enabled: false })
    return reply(result.failed ? 500 : 200, result)
  } catch {
    return reply(500, { error: 'REGISTRATION_NOTICES_FAILED' })
  }
}
