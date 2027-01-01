import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { ShopifyDispatchRefused } from '../../extensions/shopify/auth'
import {
  listingApi,
  ListingAttributeRefused,
  type ListingProduct,
} from '../../extensions/shopify/listing'
import { open, seal, sealedBox } from '../platform/credentials'
import { shopifyAccessToken } from './shopify-connection'
import { verifiedDraftProof } from './shopify-draft'
import { digest } from './shopify-published-state'
import {
  listingCommand,
  listingFields,
  type ListingField,
  type ListingReview,
} from './shopify-listing-types'
import { readStorefront } from './storefront'
import { language, type Fields } from './storefront-types'

const binding = z.object({
  actor: z.guid(),
  activation: z.uuid(),
  version: z.int().positive(),
  gallery: z.int().nonnegative(),
  language,
  revision: z.string(),
  control: z.string(),
  shop: z.string(),
  exportId: z.guid(),
  product: z.string().regex(/^gid:\/\/shopify\/Product\/[1-9]\d*$/),
  variant: z.string().regex(/^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/),
  sku: z.string().min(1),
})
const stepResult = z.object({
  binding,
  step: z.int().nonnegative(),
  receipt: sealedBox.nullable(),
  proof: z.unknown(),
  reconciled: z.boolean(),
})
const fieldName = z.enum(listingFields)
const pair = z.object({
  remote: z.string(),
  local: z.string(),
  batch: z.uuid().optional(),
})
const history = z.strictObject({
  known: z.partialRecord(fieldName, pair),
  pending: z.object({ field: fieldName, target: pair }).nullable(),
})
function stop(reason = 'SHOPIFY_LISTING_CHANGED'): never {
  throw new Error(reason)
}
export function listingHtml(text: string) {
  const escaped = text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  return escaped
    .split('\n')
    .map((line) => '<p>' + (line || '<br>') + '</p>')
    .join('')
}
function remoteValue(p: ListingProduct, field: ListingField) {
  switch (field) {
    case 'description':
      return p.descriptionHtml
    case 'brand':
      return p.vendor
    case 'seoTitle':
      return p.seo.title
    case 'seoDescription':
      return p.seo.description
    case 'tags':
      return [...p.tags].sort()
    case 'title':
      return p.title
    default:
      return p[field]?.value ?? null
  }
}
function attribute(k: ListingField) {
  return k === 'size' || k === 'material' || k === 'condition'
}
function readBack(p: ListingProduct, k: ListingField) {
  return attribute(k) && p[k]?.type !== 'single_line_text_field'
    ? null
    : digest(remoteValue(p, k))
}
function fingerprint(p: ListingProduct, k: ListingField) {
  return digest(attribute(k) ? p[k] : remoteValue(p, k))
}
function plan(p: ListingProduct, k: ListingField, fields: Fields) {
  const local = fields[k]
  // Missing translations, local suppressions and empty attributes never delete remote data.
  if (local == null) return null
  const current = remoteValue(p, k)
  const prev = digest(current)
  const managed = k === 'size' || k === 'material' || k === 'condition'
  const locked = managed && !!p[k] && p[k].type !== 'single_line_text_field'
  let value: string | string[]
  let expected: string | string[]
  if (k === 'tags') {
    if (!Array.isArray(local)) return stop()
    const existing = new Set(p.tags.map((t) => t.toLowerCase()))
    value = local.filter((t) => !existing.has(t.toLowerCase()))
    expected = [...p.tags, ...value].sort()
  } else {
    if (typeof local !== 'string') return stop()
    value = k === 'description' ? listingHtml(local) : local
    expected = value
  }
  const next = { remote: digest(expected), local: digest(local) }
  return {
    prev,
    next,
    locked,
    value,
    expected,
    current,
    changed: prev !== next.remote,
  }
}
const show = (v: string | string[] | null) =>
  Array.isArray(v) ? v.join(', ') : (v ?? '')
export const listingErrors = [
  'SHOPIFY_LISTING_CHANGED',
  'SHOPIFY_LISTING_DISABLED',
  'SHOPIFY_LISTING_PENDING',
  'SHOPIFY_LISTING_UNVERIFIED',
  'SHOPIFY_LISTING_MISSING',
  'SHOPIFY_PAUSED',
  'FORBIDDEN',
]

// Only the server-side queue can bind a confirmed field to its own attempt.
export type ListingEvidence = {
  identity: string
  fields: {
    field: ListingField
    source: string
    target: string | null
    confirmed: string | null
  }[]
}
type ListingHooks = {
  batch?: string
  queueStep?: number
  observe?: (snapshot: ListingEvidence) => void
}
export async function syncShopifyListing(
  client: SupabaseClient,
  input: unknown,
  env: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
  hooks?: ListingHooks,
): Promise<ListingReview> {
  const cmd = listingCommand.parse(input)
  const { tenantId, itemId } = cmd
  const draft = await readStorefront(client, tenantId, itemId)
  if (
    !draft?.listingLanguage ||
    cmd.language !== draft.listingLanguage ||
    draft.version !== cmd.version ||
    draft.activation !== cmd.activation ||
    draft.galleryRevision !== cmd.gallery
  )
    stop()
  const fields = draft.documents[cmd.language] ?? {}
  const checkpoint = async (
    bound: z.infer<typeof binding> | null,
    step: number | null,
    receipt: z.infer<typeof sealedBox> | null,
    queueStep?: number,
  ) => {
    const { data, error } = await client.rpc(
      queueStep === undefined ? 'shopify_listing_step' : 'shopify_queue_intent',
      {
        ...(queueStep === undefined ? {} : { p_queue: queueStep }),
        p_tenant: tenantId,
        p_item: itemId,
        p_binding: bound,
        p_expected: step,
        p_receipt: receipt,
      },
    )
    if (error)
      stop(
        listingErrors.includes(error.message)
          ? error.message
          : 'SHOPIFY_LISTING_CHANGED',
      )
    return stepResult.parse(data)
  }
  const start = await checkpoint(null, null, null)
  const b = start.binding
  if (
    b.language !== cmd.language ||
    b.activation !== cmd.activation ||
    b.version !== cmd.version ||
    b.gallery !== cmd.gallery
  )
    stop()
  const verified = verifiedDraftProof(
    tenantId,
    itemId,
    b.exportId,
    b.product,
    start.proof,
    env,
  )
  if (!verified || verified.ids?.variantGid !== b.variant)
    stop('SHOPIFY_LISTING_UNVERIFIED')
  const { accessToken, row } = await shopifyAccessToken(
    client,
    tenantId,
    env,
    transport,
    { control: b.control, revision: b.revision },
  )
  if (
    !row.reviewed ||
    row.shopDomain !== b.shop ||
    !row.scope.split(/[,\s]+/).includes('write_products')
  )
    stop('SHOPIFY_LISTING_DISABLED')
  const purpose = (step: number) =>
    ['shopify-listing', tenantId, itemId, b.shop, b.product, step].join('/')
  let step = start.step
  const state: z.infer<typeof history> = step
    ? history.parse(open(purpose(step), start.receipt, env))
    : { known: {}, pending: null }
  const record = async (queueStep?: number) => {
    const result = await checkpoint(
      b,
      step,
      seal(purpose(step + 1), state, env),
      queueStep,
    )
    if (result.step !== step + 1) stop()
    step++
  }
  const guarded =
    (intent?: NonNullable<typeof state.pending>): typeof fetch =>
    async (url, init) => {
      try {
        if (intent) {
          state.pending = intent
          await record(hooks?.queueStep)
        } else await checkpoint(b, step, null)
      } catch (err) {
        throw new ShopifyDispatchRefused(
          err instanceof Error ? err.message : 'SHOPIFY_LISTING_CHANGED',
        )
      }
      return transport(url, init)
    }
  const api = listingApi(b.shop, accessToken, guarded())
  const read = async () => {
    const listing = await api.read(b.product)
    const v = listing.variants.nodes[0]
    if (
      listing.id !== b.product ||
      listing.marker.value !== verified.marker ||
      v.id !== b.variant ||
      v.sku !== b.sku
    )
      stop('SHOPIFY_LISTING_UNVERIFIED')
    return listing
  }
  let product = await read()
  // An interrupted write never authorizes a second mutation. Only a fresh
  // review may recover a verified result or consume an operator reconciliation.
  if (state.pending) {
    if (cmd.action !== 'review') stop()
    const { field, target } = state.pending
    if (readBack(product, field) === target.remote) state.known[field] = target
    else if (!start.reconciled) stop('SHOPIFY_LISTING_PENDING')
    state.pending = null
    await record()
  }
  const stamp = () => digest([tenantId, itemId, b, step, product, fields])
  function review(): ListingReview {
    hooks?.observe?.({
      identity: digest([b, fields]),
      fields: listingFields.map((field) => {
        const known = state.known[field]
        const current = readBack(product, field)
        return {
          field,
          source: digest([fingerprint(product, field), known]),
          target: plan(product, field, fields)?.next.remote ?? null,
          confirmed:
            hooks.batch &&
            known?.batch === hooks.batch &&
            current === known.remote
              ? current
              : null,
        }
      }),
    })
    return {
      review: stamp(),
      rows: listingFields.flatMap((field) => {
        const change = plan(product, field, fields)
        if (!change?.changed) return []
        const last = state.known[field]
        return [
          {
            field,
            current: show(change.current),
            proposed: show(change.expected),
            locked: change.locked,
            competing:
              !!last &&
              last.remote !== change.prev &&
              last.local !== change.next.local,
            conflict: last
              ? last.remote !== change.prev
              : !!show(change.current),
          },
        ]
      }),
    }
  }
  if (cmd.action === 'review') return review()
  if (cmd.review !== stamp()) stop()
  const chosen = listingFields.filter((k) => cmd.choices[k])
  for (const k of chosen) {
    const change = plan(product, k, fields)
    if (!change?.changed || (change.locked && cmd.choices[k] === 'write'))
      stop()
  }
  for (const k of chosen) {
    const change = plan(product, k, fields)
    if (!change?.changed) stop()
    if (cmd.choices[k] === 'keep') {
      state.known[k] = { local: change.next.local, remote: change.prev }
      await record()
      continue
    }
    const before = await read()
    if (change.locked || digest(before) !== digest(product)) stop()
    const target = hooks?.batch
      ? { ...change.next, batch: hooks.batch }
      : change.next
    const writer = listingApi(
      b.shop,
      accessToken,
      guarded({ field: k, target }),
    )
    try {
      await writer.write(before, k, change.value)
    } catch (error) {
      // Shopify rejects throttled commands before execution. Network failures
      // and ambiguous responses must leave the intent pending.
      if (error instanceof Error && error.message === 'SHOPIFY_RATE_LIMITED') {
        state.pending = null
        await record()
        throw error
      }
      if (!(error instanceof ListingAttributeRefused)) throw error
      state.pending = null
      await record()
      stop()
    }
    const after = await read()
    if (readBack(after, k) !== change.next.remote)
      stop('SHOPIFY_LISTING_PENDING')
    state.known[k] = target
    state.pending = null
    await record()
    // Other edits between the check and read-back require a new review.
    if (
      listingFields.some(
        (other) =>
          other !== k &&
          fingerprint(before, other) !== fingerprint(after, other),
      )
    )
      stop()
    product = after
  }
  await checkpoint(b, step, null)
  return review()
}
