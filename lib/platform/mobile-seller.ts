import { operatorAssuranceBlocked } from '@/lib/engine/operator-assurance'
import { createClient } from '@supabase/supabase-js'
import { supabaseEnv } from '@/lib/supabase/env'
import { readMySellerAccounts } from '@/lib/engine/seller-portal'
import { centralIdentityEmail } from './central-identity'

export class MobileRequestError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code)
  }
}

export function mobileOrigin(request: Request): string | null {
  const origin = request.headers.get('origin')
  // Native apps do not send Origin. Identity still requires a verified bearer.
  if (origin === null) return null
  const allowed = (process.env.KOMISIO_MOBILE_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => {
      try {
        const url = new URL(entry)
        return (
          url.origin === entry &&
          (url.protocol === 'https:' ||
            (url.protocol === 'http:' &&
              ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
        )
      } catch {
        return false
      }
    })
  if (!allowed.includes(origin)) throw new MobileRequestError('FORBIDDEN', 403)
  return origin
}

async function verifiedIdentity(
  request: Request,
  identity: 'email' | 'central' | 'account',
  serverHeaders: Record<string, string> = {},
  expectedUserId?: string,
) {
  const authorization = request.headers.get('authorization') ?? ''
  const token =
    /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(
      authorization,
    )?.[1]
  if (!token || token.length > 16384)
    throw new MobileRequestError('AUTH_REQUIRED', 401)
  const { url, key } = supabaseEnv()
  // Deliberately stateless: cookies and any staff session cannot supply identity.
  const client = createClient(url, key, {
    global: { headers: { ...serverHeaders, Authorization: `Bearer ${token}` } },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
  const { data, error } = await client.auth.getUser(token)
  if (error) {
    const invalid = error.status === 401 || error.status === 403
    throw new MobileRequestError(
      invalid ? 'AUTH_REQUIRED' : 'REQUEST_FAILED',
      invalid ? 401 : 503,
    )
  }
  if (!data.user) throw new MobileRequestError('AUTH_REQUIRED', 401)
  if (
    identity === 'email' &&
    (!data.user.email ||
      !data.user.email_confirmed_at ||
      data.user.is_anonymous)
  )
    throw new MobileRequestError('AUTH_REQUIRED', 401)
  if (expectedUserId !== undefined && data.user.id !== expectedUserId)
    throw new MobileRequestError('FORBIDDEN', 403)
  if (data.user.app_metadata.komisio_password_recovery_pending === true)
    throw new MobileRequestError('PASSWORD_UPDATE_REQUIRED', 409)
  if (identity === 'central' && !centralIdentityEmail(data.user))
    throw new MobileRequestError('AUTH_REQUIRED', 401)
  const assurance = await client.auth.mfa.getAuthenticatorAssuranceLevel(token)
  if (
    assurance.error ||
    !assurance.data ||
    !['aal1', 'aal2'].includes(assurance.data.nextLevel ?? '')
  )
    throw new MobileRequestError('REQUEST_FAILED', 503)
  if (!['aal1', 'aal2'].includes(assurance.data.currentLevel ?? ''))
    throw new MobileRequestError('AUTH_REQUIRED', 401)
  if (
    assurance.data.nextLevel === 'aal2' &&
    assurance.data.currentLevel !== 'aal2'
  )
    throw new MobileRequestError('MFA_REQUIRED', 403)
  const blocked = await operatorAssuranceBlocked(client).catch(() => {
    throw new MobileRequestError('REQUEST_FAILED', 503)
  })
  if (blocked) throw new MobileRequestError('MFA_REQUIRED', 403)
  return { client, userId: data.user.id }
}

async function mobileVerifiedClient(
  ...args: Parameters<typeof verifiedIdentity>
) {
  return (await verifiedIdentity(...args)).client
}

export function mobileStoreIdentity(request: Request) {
  return verifiedIdentity(request, 'email')
}

/** A pilot is scoped to one verified user, independent of store access. */
export function mobileScanClient(request: Request, expectedUserId: string) {
  const key = process.env.KOMISIO_FINDS_SERVER_KEY
  return mobileVerifiedClient(
    request,
    'central',
    key && /^[a-f0-9]{64}$/.test(key) ? { 'x-komisio-finds': key } : {},
    expectedUserId,
  )
}

/** Existing seller, bank and payout commands retain email verification. */
export function mobileIdentityClient(request: Request) {
  return mobileVerifiedClient(request, 'email')
}

/** External intake only; ownership remains separate from store seller identity. */
export function mobileExternalIdentityClient(request: Request) {
  return mobileVerifiedClient(request, 'central')
}

/** Optional upload attestation uses our capability, never incoming headers. */
export async function mobileExternalPhotoUploadClient(request: Request) {
  const key = process.env.KOMISIO_SELLER_AI_SERVER_KEY
  const verifyContent = !!key && /^[a-f0-9]{64}$/i.test(key)
  const client = await mobileVerifiedClient(
    request,
    'central',
    verifyContent ? { 'x-komisio-seller-ai': key } : {},
  )
  return { client, verifyContent }
}

/** Server capability is never copied from a caller-controlled header. */
export function mobileShippingClient(request: Request, serverKey: string) {
  return mobileVerifiedClient(request, 'central', {
    'x-komisio-shipping': serverKey,
  })
}

/** The capability is server-owned; incoming request headers cannot supply it. */
export function mobilePhotoAiClient(request: Request) {
  const key = process.env.KOMISIO_SELLER_AI_SERVER_KEY
  if (!key || !/^[a-f0-9]{64}$/i.test(key))
    throw new Error('ASSISTANCE_DISABLED')
  return mobileVerifiedClient(request, 'central', {
    'x-komisio-seller-ai': key,
  })
}

/** Installation consent only; the engine separately checks event ownership. */
export function mobilePushClient(request: Request) {
  return mobileVerifiedClient(request, 'central')
}

/** Self-only privacy requests need no store membership. */
export function mobileAccountClient(request: Request) {
  return mobileVerifiedClient(request, 'account')
}

export async function mobileSellerClient(
  request: Request,
  tenant: string,
  seller: string,
) {
  const client = await mobileIdentityClient(request)
  const accounts = await readMySellerAccounts(client)
  if (
    accounts.filter((a) => a.tenantId === tenant && a.sellerId === seller)
      .length !== 1
  )
    throw new MobileRequestError('FORBIDDEN', 403)
  return client
}

export async function mobileJson(request: Request): Promise<unknown> {
  if (
    request.headers.get('content-type')?.split(';')[0].trim() !==
    'application/json'
  )
    throw new MobileRequestError('INVALID_INPUT', 415)
  const reader = request.body?.getReader()
  if (!reader) throw new MobileRequestError('INVALID_INPUT', 400)
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 8192) {
        await reader.cancel()
        throw new MobileRequestError('INVALID_INPUT', 413)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
    )
  } catch {
    throw new MobileRequestError('INVALID_INPUT', 400)
  }
}
