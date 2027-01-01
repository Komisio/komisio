import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { open, seal, sealedBox } from '../platform/credentials'
import { digest } from './shopify-published-state'
import { publishedShopifyMedia } from './shopify-published'
import { syncShopifyListing, type ListingEvidence } from './shopify-listing'
import { listingFields, type Choices } from './shopify-listing-types'
import { readStorefront } from './storefront'
import {
  queueRow,
  queueChoices,
  queueCommand,
  type QueueReason,
  type QueueFilter,
} from './shopify-queue-types'

const approval = z.object({
  batch: z.uuid(),
  media: z.string(),
  review: z.string(),
  identity: z.string(),
  choices: queueChoices,
  fields: z
    .array(
      z.object({
        field: z.enum(listingFields),
        source: z.string(),
        target: z.string().nullable(),
      }),
    )
    .length(listingFields.length),
})
const header = z.object({
  step: z.int(),
  actor: z.guid(),
  state: z.string().nullable(),
  receipt: sealedBox.nullable(),
  busy: z.boolean(),
})
function changed(): never {
  throw new Error('SHOPIFY_QUEUE_CHANGED')
}
function reason(e: unknown): QueueReason {
  const name = e instanceof Error ? e.message : ''
  if (name === 'SHOPIFY_QUEUE_INCOMPLETE') return 'incomplete'
  if (name.startsWith('SHOPIFY_MEDIA_')) return 'media'
  if (['SHOPIFY_LISTING_UNVERIFIED', 'SHOPIFY_LISTING_MISSING'].includes(name))
    return 'unverified'
  if (['SHOPIFY_QUEUE_CHANGED', 'SHOPIFY_LISTING_CHANGED'].includes(name))
    return 'changed'
  if (
    [
      'SHOPIFY_PAUSED',
      'SHOPIFY_LISTING_DISABLED',
      'SHOPIFY_NOT_CONNECTED',
      'SHOPIFY_AUTH_REQUIRED',
      'SHOPIFY_CONNECTION_CHANGED',
    ].includes(name)
  )
    return 'connection'
  return 'uncertain'
}
export class StaleQueueClaim extends Error {}
function purposeFor(
  tenant: string,
  item: string,
  actor: string,
  action: string,
  step: number,
) {
  return ['listing-queue', tenant, item, actor, action, step].join('/')
}
const completion = z.object({ batch: z.uuid(), review: z.string().length(64) })
export async function queuePage(
  client: SupabaseClient,
  tenantId: string,
  after: string | null = null,
  filter: QueueFilter = 'all',
  env: Record<string, string | undefined> = process.env,
) {
  // The database cannot authenticate receipts. A held item may have any
  // claimed status. Bound the work per request and keep the raw cursor so
  // an empty window cannot hide later items.
  let cursor = after
  const result: z.infer<typeof queueRow>[] = []
  for (let window = 0; window < 5; window++) {
    const { data, error } = await client.rpc('shopify_queue_page', {
      p_tenant: tenantId,
      p_after: cursor,
      p_filter: filter === 'held' ? 'all' : filter,
    })
    if (error || data === null) return null
    const rows = z
      .array(
        queueRow.extend({
          author: z.guid().optional(),
          evidence: z.unknown().optional(),
        }),
      )
      .max(21)
      .parse(data)
      .map(({ author, evidence, ...row }) => {
        if (!['approved', 'retry', 'done'].includes(row.state)) return row
        try {
          if (!author) changed()
          const box = open(
            purposeFor(tenantId, row.itemId, author, row.state, row.step),
            evidence,
            env,
          )
          if (row.state === 'done') completion.parse(box)
          else approval.parse(box)
          return row
        } catch {
          return {
            ...row,
            state: 'held' as const,
            reason: 'uncertain' as const,
          }
        }
      })
    // Reserve the last row of a full response for lookahead.
    for (const [index, row] of rows.slice(0, 20).entries()) {
      if (filter === 'all' || row.state === filter) result.push(row)
      cursor = row.itemId
      if (result.length === 20)
        return { rows: result, next: index < rows.length - 1 ? cursor : null }
    }
    if (rows.length < 21) return { rows: result, next: null }
  }
  return { rows: result, next: cursor }
}

// A different value is acceptable only if our own journal confirms this
// exact approved target. This includes tags added to the original set.
function remaining(a: z.infer<typeof approval>, now: ListingEvidence) {
  if (now.identity !== a.identity) changed()
  const choices: Choices = {}
  for (const [index, field] of now.fields.entries()) {
    const prior = a.fields[index]
    if (prior.field !== field.field) changed()
    const write = a.choices[field.field] === 'write'
    if (field.source === prior.source) {
      if (write) choices[field.field] = 'write'
    } else if (!write || !prior.target || field.confirmed !== prior.target)
      changed()
  }
  return choices
}
export async function shopifyQueue(
  client: SupabaseClient,
  input: unknown,
  env: Record<string, string | undefined>,
  http: typeof fetch = fetch,
) {
  const cmd = queueCommand.parse(input)
  const { tenantId } = cmd
  if (cmd.action === 'page')
    return (
      (await queuePage(client, tenantId, cmd.after, cmd.filter, env)) ??
      changed()
    )
  const { itemId } = cmd
  let step = cmd.step
  const advance = async (
    action: string,
    receipt: z.infer<typeof sealedBox> | null = null,
    stamp: object | null = null,
    issue: QueueReason | null = null,
  ) => {
    const { data, error } = await client.rpc('shopify_queue_step', {
      p_tenant: tenantId,
      p_item: itemId,
      p_expected: step,
      p_action: action,
      p_receipt: receipt,
      p_stamp: stamp,
      p_reason: issue,
    })
    if (
      error?.message === 'SHOPIFY_QUEUE_CHANGED' &&
      cmd.action === 'run' &&
      ['read', 'running'].includes(action)
    )
      throw new StaleQueueClaim()
    if (error)
      throw new Error(
        error.message.startsWith('SHOPIFY_')
          ? error.message
          : 'SHOPIFY_QUEUE_CHANGED',
      )
    const next = step + Number(!['check', 'read'].includes(action))
    if (data?.step !== next) changed()
    step = next
    return data
  }
  const start = header.parse(await advance('read'))
  if (start.busy) changed()
  const purpose = (action: string, n: number) =>
    purposeFor(tenantId, itemId, start.actor, action, n)
  if (cmd.action === 'cancel') {
    await advance('cancelled')
    return { state: 'cancelled', step }
  }
  const media = async () => {
    const r = await publishedShopifyMedia(
      client,
      { tenantId, itemId, action: 'review' },
      env,
      http,
    )
    if (
      !r.review ||
      r.mediaStep === undefined ||
      !r.approvalId ||
      r.pending ||
      r.remoteChanged ||
      !r.desired?.length ||
      r.desired.some((id, i) => !id || id !== r.order?.[i])
    )
      throw new Error('SHOPIFY_MEDIA_REVIEW')
    return { media: r.review, mediaStep: r.mediaStep, approvalId: r.approvalId }
  }
  const compare = async (batch?: string) => {
    const draft = await readStorefront(client, tenantId, itemId)
    if (cmd.action === 'compare' && draft?.version !== cmd.version) changed()
    const language = draft?.listingLanguage
    if (
      !draft ||
      !language ||
      !draft.documents[language]?.title ||
      !draft.documents[language]?.description
    )
      throw new Error('SHOPIFY_QUEUE_INCOMPLETE')
    const target = {
      tenantId,
      itemId,
      activation: draft.activation,
      version: draft.version,
      gallery: draft.galleryRevision,
      language,
    }
    const { media: gallery, mediaStep, approvalId } = await media()
    let evidence: ListingEvidence | undefined
    const listing = await syncShopifyListing(
      client,
      { ...target, action: 'review' },
      env,
      http,
      {
        batch,
        observe: (v) => {
          evidence = v
        },
      },
    )
    if (!evidence) changed()
    const review = digest([listing.review, gallery])
    return {
      target,
      listing,
      review,
      evidence,
      media: gallery,
      stamp: {
        activation: target.activation,
        version: target.version,
        gallery: target.gallery,
        language,
        approvalId,
        mediaStep,
      },
    }
  }
  if (cmd.action !== 'run') {
    try {
      const c = await compare()
      // A cancelled or superseded comparison must not authorize re-approval.
      const review = digest([step, c.review])
      if (cmd.action === 'compare') return { review, rows: c.listing.rows }
      const { choices } = cmd
      if (
        review !== cmd.review ||
        Object.keys(choices).length !== c.listing.rows.length ||
        !Object.values(choices).includes('write') ||
        c.listing.rows.some(
          (r) =>
            !choices[r.field] || (r.locked && choices[r.field] === 'write'),
        )
      )
        changed()
      const grant = approval.parse({
        batch: randomUUID(),
        ...c.evidence,
        media: c.media,
        review: c.review,
        choices,
      })
      await advance(
        'approved',
        seal(purpose('approved', step + 1), grant, env),
        c.stamp,
      )
      return { state: 'approved', step }
    } catch (e) {
      return {
        error:
          e instanceof Error && e.message === 'SHOPIFY_RATE_LIMITED'
            ? 'retry'
            : reason(e),
      }
    }
  }
  if (!['approved', 'retry'].includes(start.state ?? '') || !start.receipt)
    changed()
  const a = approval.parse(
    open(purpose(start.state!, step), start.receipt, env),
  )
  const proof = (state: string) => seal(purpose(state, step + 1), a, env)
  await advance('running', proof('running'))
  try {
    await advance('check')
    const c = await compare(a.batch)
    if (
      c.media !== a.media ||
      (start.state === 'approved' && c.review !== a.review)
    )
      changed()
    const choices = remaining(a, c.evidence)
    if (Object.keys(choices).length) {
      await syncShopifyListing(
        client,
        { ...c.target, action: 'apply', review: c.listing.review, choices },
        env,
        http,
        {
          batch: a.batch,
          queueStep: step,
        },
      )
    }
    const after = await compare(a.batch)
    if (
      after.media !== a.media ||
      Object.keys(remaining(a, after.evidence)).length
    )
      changed()
    await advance(
      'done',
      seal(
        purpose('done', step + 1),
        { batch: a.batch, review: after.review },
        env,
      ),
    )
    return { state: 'done', step }
  } catch (e) {
    if (e instanceof Error && e.message === 'SHOPIFY_RATE_LIMITED') {
      await advance('retry', proof('retry'))
      return { state: 'retry', step }
    }
    const issue = reason(e)
    await advance('held', null, null, issue)
    return { state: 'held', step, reason: issue }
  }
}
