import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  authorizeUrl,
  exchangeCode,
  readShop,
  refreshTokens,
  shopDomain,
  shopifyEnvironment,
  shopifyIssue,
  verifyCallbackHmac,
  verifyShop,
  type ShopifyEnvironment,
  type TokenSet,
} from '../../extensions/shopify/auth'
import {
  credentialKeyConfigured,
  open,
  seal,
  sealedBox,
  signState,
  verifyState,
} from '../platform/credentials'

// The store's Shopify connection: start the OAuth round trip for a named
// shop, complete it by verifying the shop and sealing the token, check it
// read-only, disconnect. All database writes go through engine functions;
// the token exists in clear text only inside a request on the server.
// An expiring token is renewed with the refresh token before use and the
// new pair stored against the connection revision it was read at; without a
// refresh token an expired token reads as "reconnect needed".
const PURPOSE = 'shopify-connection'
const STATE_TTL = 600

export const connectionStatus = z.object({
  connected: z.boolean(),
  shopDomain: z.string().nullable(),
  shopName: z.string().nullable(),
  currency: z.string().nullable(),
  scope: z.string().nullable(),
  expiresAt: z.string().nullable(),
  connectedAt: z.string().nullable(),
  refreshedAt: z.string().nullable(),
  events: z
    .array(
      z.object({
        kind: z.enum([
          'connected',
          'refreshed',
          'checked',
          'refused',
          'disconnected',
        ]),
        detail: z.record(z.string(), z.unknown()),
        occurredAt: z.string(),
      }),
    )
    .max(20),
})
export type ShopifyConnectionStatus = z.infer<typeof connectionStatus>

export async function readShopifyStatus(
  client: SupabaseClient,
  tenantInput: string,
) {
  const r = await client.rpc('shopify_connection_status', {
    p_tenant: z.uuid().parse(tenantInput),
  })
  if (r.error?.code === 'PGRST202')
    return connectionStatus.parse({
      connected: false,
      shopDomain: null,
      shopName: null,
      currency: null,
      scope: null,
      expiresAt: null,
      connectedAt: null,
      refreshedAt: null,
      events: [],
    })
  if (r.error) throw new Error('FORBIDDEN')
  return connectionStatus.parse(r.data)
}

async function requireOwner(client: SupabaseClient, tenantId: string) {
  z.uuid().parse(tenantId)
  // The automation identity passes here; the database functions decide
  // what its scope opens (the order pull, nothing else).
  const role = await client.rpc('tenant_role', { p_tenant: tenantId })
  if (role.error || !['owner', 'admin', 'automation'].includes(role.data ?? ''))
    throw new Error('FORBIDDEN')
}

function ready(tenantId: string, source: ShopifyEnvironment) {
  const env = shopifyEnvironment(source)
  if (shopifyIssue(tenantId, env)) throw new Error('SHOPIFY_NOT_CONNECTED')
  if (!credentialKeyConfigured(source as Record<string, string | undefined>))
    throw new Error('CREDENTIAL_KEY_MISSING')
  return env
}

/** The authorisation URL for one named shop and the signed state the callback must return. */
export async function startShopifyConnection(
  client: SupabaseClient,
  tenantId: string,
  shopInput: string,
  redirectUri: string,
  source: Record<string, string | undefined>,
) {
  await requireOwner(client, tenantId)
  const env = ready(tenantId, source)
  const shop = shopDomain.parse(shopInput)
  const state = signState(PURPOSE, { tenantId, shop }, STATE_TTL, source)
  return { url: authorizeUrl(env, shop, redirectUri, state), state }
}

const stored = z.object({
  shopDomain: z.string(),
  shopName: z.string(),
  currency: z.string(),
  cipher: sealedBox,
  scope: z.string(),
  expiresAt: z.string().nullable(),
  revision: z.string().regex(/^[1-9]\d*$/),
  control: z.string().regex(/^\d+$/),
  reviewed: z.boolean(),
})

async function persist(
  client: SupabaseClient,
  tenantId: string,
  shop: { myshopifyDomain: string; name: string; currencyCode: string },
  tokens: TokenSet,
  source: Record<string, string | undefined>,
) {
  const cipher = seal(
    PURPOSE,
    {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? null,
    },
    source,
  )
  const r = await client.rpc('store_shopify_connection', {
    p_tenant: tenantId,
    p_shop_domain: shop.myshopifyDomain,
    p_shop_name: shop.name,
    p_currency: shop.currencyCode,
    p_cipher: cipher,
    p_scope: tokens.scope ?? '',
    p_expires_at: tokens.expires_in ? expiryFrom(tokens.expires_in) : null,
  })
  if (r.error) throw new Error(r.error.message)
  if (r.data?.error) throw new Error(r.data.error)
}

/**
 * The callback: verify Shopify's hmac and our state, exchange the code for
 * the shop named in the state, read the shop, refuse any other shop
 * (recording the refusal without the token), then seal and store.
 */
export async function completeShopifyConnection(
  client: SupabaseClient,
  input: { params: URLSearchParams; cookieState: string | null },
  source: Record<string, string | undefined>,
  http?: typeof fetch,
) {
  const stateParam = input.params.get('state')
  const state = verifyState(PURPOSE, stateParam, source)
  if (!state || !input.cookieState || input.cookieState !== stateParam)
    throw new Error('SHOPIFY_STATE_INVALID')
  const tenantId = z.uuid().parse(state.tenantId)
  await requireOwner(client, tenantId)
  const env = ready(tenantId, source)
  if (!verifyCallbackHmac(env, input.params))
    throw new Error('SHOPIFY_STATE_INVALID')
  const shop = shopDomain.parse(state.shop)
  const answered = shopDomain.safeParse(input.params.get('shop') ?? '')
  if (!answered.success || answered.data !== shop)
    throw new Error('SHOPIFY_WRONG_SHOP')
  const tokens = await exchangeCode(
    env,
    shop,
    input.params.get('code') ?? '',
    http,
  )
  const info = await readShop(shop, tokens.access_token, http)
  try {
    verifyShop(shop, info)
  } catch {
    await client.rpc('record_shopify_check', {
      p_tenant: tenantId,
      p_kind: 'refused',
      p_detail: {
        shop_domain: info.myshopifyDomain,
        reason: 'SHOPIFY_WRONG_SHOP',
      },
    })
    throw new Error('SHOPIFY_WRONG_SHOP')
  }
  await persist(client, tenantId, info, tokens, source)
  return { tenantId, shopDomain: info.myshopifyDomain, shopName: info.name }
}

/** Renew when less than this remains, so a token never expires mid-request. */
const RENEW_MARGIN_MS = 120_000

function expiryFrom(expiresIn: number | undefined) {
  return new Date(
    Date.now() + Math.max(60, (expiresIn ?? 3600) - 60) * 1000,
  ).toISOString()
}

/**
 * A valid access token for the store. An expiring token is renewed first and
 * the new pair stored against the revision the connection was read at; a
 * connection replaced in between refuses the store (Shopify keeps the old
 * refresh token valid until the new one is used, so nothing is lost). Without
 * a refresh token an expired token asks for a reconnect.
 */
export async function shopifyAccessToken(
  client: SupabaseClient,
  tenantId: string,
  source: Record<string, string | undefined>,
  http?: typeof fetch,
  reservation?: { control: string; revision: string },
) {
  await requireOwner(client, tenantId)
  const env = ready(tenantId, source)
  const r = await client.rpc('read_shopify_connection', { p_tenant: tenantId })
  if (r.error)
    throw new Error(
      r.error.message === 'SHOPIFY_PAUSED' ? 'SHOPIFY_PAUSED' : 'FORBIDDEN',
    )
  if (!r.data) throw new Error('SHOPIFY_NOT_CONNECTED')
  const row = stored.parse(r.data)
  if (
    reservation &&
    (row.control !== reservation.control ||
      row.revision !== reservation.revision)
  )
    throw new Error('SHOPIFY_CONNECTION_CHANGED')

  // Recheck the grant and the operator fence on every outbound request,
  // including multi-step uploads, pagination and the token exchange.
  const check = async () => {
    const current = await client.rpc('read_shopify_connection', {
      p_tenant: tenantId,
    })
    if (current.error?.message === 'SHOPIFY_PAUSED')
      throw new Error('SHOPIFY_PAUSED')
    const decoded = stored.safeParse(current.data)
    if (
      current.error ||
      !decoded.success ||
      decoded.data.control !== row.control ||
      decoded.data.revision !== row.revision ||
      decoded.data.shopDomain !== row.shopDomain ||
      decoded.data.reviewed !== row.reviewed
    )
      throw new Error('SHOPIFY_CONNECTION_CHANGED')
  }
  const dispatch: typeof fetch = async (input, init) => {
    await check()
    return (http ?? fetch)(input, init)
  }
  const secrets = z
    .object({ accessToken: z.string(), refreshToken: z.string().nullable() })
    .parse(open(PURPOSE, row.cipher, source))
  const expiring =
    !!row.expiresAt && Date.parse(row.expiresAt) <= Date.now() + RENEW_MARGIN_MS
  if (!expiring)
    return { accessToken: secrets.accessToken, row, dispatch, check }
  if (!secrets.refreshToken || !row.revision)
    throw new Error('SHOPIFY_AUTH_REQUIRED')
  const tokens = await refreshTokens(
    env,
    row.shopDomain,
    secrets.refreshToken,
    dispatch,
  )
  const expiresAt = expiryFrom(tokens.expires_in)
  const saved = await client.rpc('refresh_shopify_tokens', {
    p_tenant: tenantId,
    p_revision: row.revision,
    p_cipher: seal(
      PURPOSE,
      {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? secrets.refreshToken,
      },
      source,
    ),
    p_scope: tokens.scope ?? row.scope,
    p_expires_at: expiresAt,
  })
  if (saved.error) throw new Error('SHOPIFY_REFRESH_FAILED')
  if (typeof saved.data === 'object' && saved.data && 'error' in saved.data)
    throw new Error('SHOPIFY_CONNECTION_CHANGED')
  row.revision = stored.shape.revision.parse(saved.data?.revision)
  row.expiresAt = expiresAt
  return { accessToken: tokens.access_token, row, dispatch, check }
}

/** Read-only: the shop Shopify answers for the stored token, checked against the stored domain. */
export async function checkShopifyConnection(
  client: SupabaseClient,
  tenantId: string,
  source: Record<string, string | undefined>,
  http?: typeof fetch,
) {
  const { accessToken, row, dispatch } = await shopifyAccessToken(
    client,
    tenantId,
    source,
    http,
  )
  const info = await readShop(row.shopDomain, accessToken, dispatch)
  if (info.myshopifyDomain !== row.shopDomain) {
    await client.rpc('record_shopify_check', {
      p_tenant: tenantId,
      p_kind: 'refused',
      p_detail: {
        shop_domain: info.myshopifyDomain,
        reason: 'SHOPIFY_WRONG_SHOP',
      },
    })
    throw new Error('SHOPIFY_WRONG_SHOP')
  }
  await client.rpc('record_shopify_check', {
    p_tenant: tenantId,
    p_kind: 'checked',
    p_detail: {
      shop_domain: info.myshopifyDomain,
      shop_name: info.name,
      currency: info.currencyCode,
    },
  })
  return {
    shopDomain: info.myshopifyDomain,
    shopName: info.name,
    currency: info.currencyCode,
    checkedAt: new Date().toISOString(),
  }
}

export async function disconnectShopify(
  client: SupabaseClient,
  tenantId: string,
) {
  await requireOwner(client, tenantId)
  const r = await client.rpc('disconnect_shopify', { p_tenant: tenantId })
  if (r.error) throw new Error('FORBIDDEN')
  return { disconnected: r.data === true }
}

export const shopifyErrorCodes = [
  'FORBIDDEN',
  'AUTH_REQUIRED',
  'TENANT_CHANGED',
  'INVALID_INPUT',
  'SHOPIFY_NOT_CONNECTED',
  'SHOPIFY_PAUSED',
  'SHOPIFY_DRAFT_HELD',
  'SHOPIFY_MEDIA_CHANGED',
  'SHOPIFY_DRAFT_BUSY',
  'SHOPIFY_DRAFT_PENDING',
  'SHOPIFY_AUTH_REQUIRED',
  'SHOPIFY_CONNECTION_FAILED',
  'SHOPIFY_RATE_LIMITED',
  'SHOPIFY_READ_FAILED',
  'SHOPIFY_WRONG_SHOP',
  'CURRENCY_MISMATCH',
  'SHOPIFY_STATE_INVALID',
  'SHOPIFY_REFRESH_INVALID_GRANT',
  'SHOPIFY_REFRESH_FAILED',
  'SHOPIFY_CONNECTION_CHANGED',
  'SHOPIFY_SETTINGS_UNAVAILABLE',
  'SHOPIFY_SETTINGS_CHANGED',
  'SHOPIFY_SETTINGS_LOCKED',
  'SHOPIFY_PUBLICATION_INVALID',
  'SHOPIFY_PUBLICATION_FAILED',
  'SHOPIFY_NO_LOCATION',
  'SHOPIFY_SKU_AMBIGUOUS',
  'SHOPIFY_PRODUCT_REJECTED',
  'SHOPIFY_OUTCOME_UNKNOWN',
  'SHOPIFY_OUTCOME_FAILED',
  'SHOPIFY_EXPORT_FAILED',
  'SHOPIFY_CURSOR_CHANGED',
  'SHOPIFY_ORDER_NOT_FOUND',
  'SHOPIFY_ORDER_HELD',
  'SHOPIFY_ORDER_CHANGED',
  'SHOPIFY_RECORD_FAILED',
  'SHOPIFY_AMOUNT_INVALID',
  'SHOPIFY_CURRENCY_MIXED',
  'SHOPIFY_ORDER_EMPTY',
  'REQUEST_CONFLICT',
  'ITEM_ALREADY_SOLD',
  'PLAN_PLUS_REQUIRED',
  'SHOPIFY_UPLOAD_REJECTED',
  'SHOPIFY_UPLOAD_FAILED',
  'SHOPIFY_IMAGE_REJECTED',
  'SHOPIFY_IMAGE_INVALID',
  'SHOPIFY_IMAGE_PRODUCT_REQUIRED',
  'SHOPIFY_IMAGE_PRODUCT_CHANGED',
  'SHOPIFY_SALE_MISSING',
  'SHOPIFY_REFUND_LINE_UNKNOWN',
  'SHOPIFY_RETURN_FAILED',
  'PARTIAL_REFUND_UNSUPPORTED',
  'LINE_ALREADY_RETURNED',
  'ITEM_NOT_FOUND',
  'ITEM_NOT_ON_SALE',
  'ITEM_ENDED',
  'CREDENTIAL_KEY_MISSING',
  'CREDENTIAL_UNREADABLE',
] as const
export function shopifyErrorCode(message: string) {
  return (
    shopifyErrorCodes.find((code) => message === code) ??
    shopifyErrorCodes.find((code) => message.includes(code)) ??
    'REQUEST_FAILED'
  )
}

/** Whether a stored expiring token has passed its expiry; legacy tokens never expire. */
export function shopifyTokenExpired(status: { expiresAt: string | null }) {
  return !!status.expiresAt && Date.parse(status.expiresAt) <= Date.now()
}
