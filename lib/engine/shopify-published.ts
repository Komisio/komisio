import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { ShopifyDispatchRefused } from '../../extensions/shopify/auth'
import { draftApi } from '../../extensions/shopify/drafts'
import {
  createProductImage,
  ShopifyImageRefused,
  stageImageUpload,
} from '../../extensions/shopify/products'
import {
  publishedGallery,
  detachPublishedImage,
} from '../../extensions/shopify/published-media'
import { open, seal, sealedBox } from '../platform/credentials'
import { shopifyAccessToken } from './shopify-connection'
import { verifiedDraftProof } from './shopify-draft'
import { readApprovedShopifyWebCopy, readShopifyMedia } from './shopify-media'
import {
  changed,
  checkManaged,
  afterReconciliation,
  digest,
  hold,
  mediaId,
  pending,
  publishedState,
  ready,
  reconcile,
  same,
  snapshot,
  type PublishedState,
  type Intent,
} from './shopify-published-state'

const target = {
  tenantId: z.uuid().toLowerCase(),
  itemId: z.guid().toLowerCase(),
}
const reviewed = {
  ...target,
  approvalId: z.guid().toLowerCase(),
  review: z.string().regex(/^[0-9a-f]{64}$/),
}
export const publishedCommand = z.discriminatedUnion('action', [
  z.strictObject({ ...target, action: z.literal('review') }),
  z.strictObject({ ...reviewed, action: z.literal('sync') }),
  z.strictObject({
    ...reviewed,
    action: z.literal('detach'),
    confirmRemoval: mediaId,
  }),
])
const checkpoint = z.object({
  control: z.string().regex(/^\d+$/),
  step: z.number().int().nonnegative(),
  receipt: sealedBox.nullable(),
  draft: z.object({ exportId: z.guid(), proof: z.unknown() }).nullable(),
})

export const publishedErrors = [
  'FORBIDDEN',
  'SHOPIFY_MEDIA_CHANGED',
  'SHOPIFY_MEDIA_DISABLED',
  'SHOPIFY_MEDIA_BUSY',
  'SHOPIFY_CONNECTION_CHANGED',
  'SHOPIFY_PAUSED',
  'SHOPIFY_MEDIA_REVIEW',
  'SHOPIFY_MEDIA_PENDING',
  'SHOPIFY_FILES_REQUIRED',
  'SHOPIFY_IMAGE_REJECTED',
  'SHOPIFY_NOT_CONNECTED',
  'SHOPIFY_AUTH_REQUIRED',
  'SHOPIFY_RATE_LIMITED',
]

// No product export, stock command or price update is part of this path.
export async function publishedShopifyMedia(
  client: SupabaseClient,
  input: unknown,
  source: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
) {
  const cmd = publishedCommand.parse(input)
  const { tenantId, itemId } = cmd
  const { context, approved } = await readShopifyMedia(client, tenantId, itemId)
  if (!approved || !context.productGid || context.legacy.status === 'review')
    return changed()
  const product = context.productGid
  const approvalId = approved.requestId
  if (cmd.action !== 'review' && cmd.approvalId !== approvalId) changed()
  const revision = context.connectionRevision
  const images = approved.images.map((i) => ({
    ...i,
    key: i.photoId + '/' + i.derivative.sha256,
  }))
  const selection = digest(images.map((i) => i.key))

  let control: string | null = null
  const journal = async (
    expected: number | null,
    receipt: z.infer<typeof sealedBox> | null = null,
  ) => {
    const r = await client.rpc('shopify_published_step', {
      p_tenant: tenantId,
      p_item: itemId,
      p_product: product,
      p_control: control,
      p_revision: revision,
      p_approval: approvalId,
      p_expected: expected,
      p_receipt: receipt,
    })
    if (r.error) {
      if (publishedErrors.includes(r.error.message))
        throw new Error(r.error.message)
      return hold()
    }
    const result = checkpoint.parse(r.data)
    if (control !== null && control !== result.control) changed()
    return result
  }
  const start = await journal(null)
  control = start.control
  const { accessToken: token, row } = await shopifyAccessToken(
    client,
    tenantId,
    source,
    transport,
    { control, revision },
  )
  if (row.revision !== revision || !row.reviewed) changed()
  const shop = row.shopDomain
  const canDetach = row.scope.split(/[,\s]+/).includes('write_files')
  const purpose = (n: number) =>
    ['shopify-published', tenantId, itemId, shop, product, n].join('/')
  const authority = digest([revision, control, approvalId])
  const verifiedPin = (pin: string) =>
    source.KOMISIO_SHOPIFY_VERIFIED_GALLERIES?.split(',').some(
      (v) => v.trim() === pin,
    )
  let step = start.step
  let state: PublishedState
  const save = async () => {
    const r = await journal(step, seal(purpose(step + 1), state, source))
    if (r.step !== step + 1) hold()
    step = r.step
  }
  const guarded =
    (intent?: Intent): typeof fetch =>
    async (input, init) => {
      try {
        if (intent) {
          state.pending = intent
          await save()
        } else await journal(step)
      } catch (error) {
        throw new ShopifyDispatchRefused(
          error instanceof Error ? error.message : 'SHOPIFY_MEDIA_REVIEW',
        )
      }
      return transport(input, init)
    }
  const http = guarded()
  const read = () => publishedGallery(shop, token, product, http)
  const remote = await read()
  let nodes = remote.nodes
  const before = snapshot(nodes)
  if (step) {
    state = publishedState.parse(open(purpose(step), start.receipt, source))
  } else {
    const seed = {
      before,
      pending: null,
      selection,
      review: '',
      authority,
      confirmation: null,
      complete: true,
    }
    let pins: string[] | undefined
    if (start.draft) {
      const proof = verifiedDraftProof(
        tenantId,
        itemId,
        start.draft.exportId,
        product,
        start.draft.proof,
        source,
      )
      if (!proof) return hold()
      pins = proof.fingerprints
      state = publishedState.parse({
        ...seed,
        marker: proof.marker,
        managed: proof.selection.map((key, i) => ({ key, id: proof.media[i] })),
      })
    } else if (context.legacy.status === 'managed') {
      const legacy = context.legacy
      const key =
        images.find((i) => i.mediaGid === legacy.mediaGid)?.key ??
        legacy.photoId
      state = publishedState.parse({
        ...seed,
        marker: null,
        managed: [{ id: legacy.mediaGid, key }],
      })
    } else return hold()
    // Shopify can replace the content of a file without changing its ID.
    // An older ID-only receipt needs out-of-band verification before use.
    const current = state.managed.map(
      (m) => before.find((n) => n.id === m.id)?.hash ?? changed(),
    )
    if (pins) {
      if (
        pins.length !== current.length ||
        pins.some((pin, i) => pin !== current[i])
      )
        changed()
    } else {
      const pin = digest([purpose(0), state.managed, current])
      if (!verifiedPin(pin)) {
        if (cmd.action === 'review')
          return {
            verificationRequired: true,
            pin,
            product,
            managed: state.managed.map((m) => m.id),
          }
        return hold()
      }
    }
  }
  if (remote.marker !== state.marker || !ready(nodes[0])) hold()
  const link = (image: (typeof images)[number]) =>
    state.managed.find((m) => m.key === image.key || m.key === image.photoId)
  const desired = () => images.map((i) => link(i)?.id)
  const obsolete = () =>
    state.managed.filter((m) => !desired().includes(m.id)).map((m) => m.id)
  const inOrder = () => desired().every((id, i) => !!id && id === nodes[i]?.id)
  const review = digest([
    purpose(step),
    revision,
    control,
    approvalId,
    selection,
    before,
  ])
  // The marker identifies an upload, but can survive a file replacement.
  // Never automatically adopt a new version that predates our first read.
  const unverifiedUpload = () => {
    const op = state.pending
    if (op?.kind !== 'attach') return
    const candidate = nodes.find((n) => n.alt === op.marker)
    if (
      !candidate ||
      !ready(candidate) ||
      candidate.createdAt === candidate.updatedAt
    )
      return
    const pin = digest([purpose(step), op.marker, snapshot([candidate])])
    if (!verifiedPin(pin))
      return {
        verificationRequired: true,
        pin,
        product,
        managed: [candidate.id],
      }
  }
  if (!state.pending) checkManaged(state, nodes)
  const unverified = unverifiedUpload()
  if (unverified) {
    if (cmd.action === 'review') return unverified
    return hold()
  }
  if (cmd.action === 'review') {
    return {
      approvalId,
      mediaStep: step,
      review,
      product,
      canDetach,
      pending: !state.complete,
      pendingRemoval: state.complete ? null : state.confirmation,
      remoteChanged: !same(state.before, before),
      order: nodes.map((n) => n.id),
      desired: desired(),
      removable: state.complete && inOrder() ? obsolete() : [],
    }
  }
  const confirmation = cmd.action === 'detach' ? cmd.confirmRemoval : null
  const sameRequest =
    state.authority === authority &&
    state.review === cmd.review &&
    state.selection === selection &&
    state.confirmation === confirmation
  if (cmd.review !== review && !sameRequest) changed()
  // The pending receipt normally requires the original selection. After an
  // explicit operator resume, allow a fresh review to acknowledge manual
  // changes or an attachment confirmed absent. No old command can do this.
  let retryLabel: Extract<Intent, { kind: 'label' }> | undefined
  let reconciled = false
  if (!state.complete && cmd.review === review) {
    const recovery = await client.rpc('shopify_published_reconciled', {
      p_tenant: tenantId,
      p_item: itemId,
      p_step: step,
    })
    if (!recovery.error && recovery.data === true) {
      const op = state.pending
      if (
        op?.kind === 'order' &&
        op.job &&
        !(await draftApi(shop, token, http).done(op.job))
      )
        pending()
      if (confirmation && state.confirmation !== confirmation) hold()
      if (
        op?.kind === 'detach' &&
        confirmation &&
        !nodes.some((n) => n.id === op.id)
      ) {
        // The operator also reviewed any manual changes since the detach.
        // Its result can be acknowledged without another removal request.
        afterReconciliation(state, nodes)
        if (!inOrder()) hold()
        state.complete = true
        state.review = cmd.review
        state.authority = authority
        state.selection = selection
        await save()
        return { status: 'synced', retained: obsolete() }
      }
      retryLabel = afterReconciliation(state, nodes)
      reconciled = true
    }
  }
  if (
    !state.complete &&
    !reconciled &&
    (state.selection !== selection || state.confirmation !== confirmation)
  )
    hold()
  if (!state.pending) {
    if ((!state.complete || sameRequest) && !same(state.before, before))
      changed()
    if (sameRequest && state.complete)
      return { status: 'synced', retained: obsolete() }
    state.before = before
    if (confirmation) {
      if (!canDetach) throw new Error('SHOPIFY_FILES_REQUIRED')
      if (
        !inOrder() ||
        !obsolete().includes(confirmation) ||
        nodes[0].id === confirmation
      )
        hold()
    }
  }
  state.selection = selection
  state.review = cmd.review
  state.authority = authority
  state.confirmation = confirmation
  state.complete = false

  const refresh = async () => {
    const current = await read()
    if (current.marker !== state.marker || !ready(current.nodes[0])) hold()
    nodes = current.nodes
  }
  const unchanged = async () => {
    await refresh()
    if (!same(state.before, snapshot(nodes))) changed()
  }
  const finishPending = async () => {
    while (state.pending) {
      const op = state.pending
      if (op.kind === 'order' && op.job) {
        const api = draftApi(shop, token, http)
        for (let i = 0; !(await api.done(op.job)); i++) {
          if (i === 2) pending()
          await new Promise((resolve) => setTimeout(resolve, 300))
        }
      }
      await refresh()
      if (unverifiedUpload()) hold()
      const label = reconcile(state, nodes)
      state.before = snapshot(nodes)
      if (label?.kind === 'label') {
        // Only clear our own temporary upload marker.
        await draftApi(shop, token, guarded(label)).updateLabels(product, [
          { id: label.id, alt: '' },
        ])
      } else {
        state.pending = null
        // A lost final read must not leave a confirmed, now absent
        // removal target permanently required by a later retry.
        if (op.kind === 'detach') state.complete = true
        await save()
      }
    }
    checkManaged(state, nodes)
  }
  if (retryLabel) {
    await unchanged()
    await draftApi(shop, token, guarded(retryLabel)).updateLabels(product, [
      { id: retryLabel.id, alt: '' },
    ])
  }
  if (state.pending) await finishPending()

  if (confirmation) {
    if (obsolete().includes(confirmation)) {
      await unchanged()
      const accepted = await detachPublishedImage(
        shop,
        token,
        product,
        confirmation,
        guarded({ kind: 'detach', id: confirmation }),
      )
      if (!accepted) {
        state.pending = null
        state.complete = true
        state.review = ''
        await save()
        return hold()
      }
      await finishPending()
    }
  } else {
    if (nodes.length + images.filter((i) => !link(i)).length > 100) hold()
    for (const image of images) {
      if (link(image)) continue
      const bytes = await readApprovedShopifyWebCopy(client, {
        tenantId,
        itemId,
        requestId: approvalId,
        version: approved.version,
        photoId: image.photoId,
      })
      const marker = randomUUID()
      const url = await stageImageUpload(
        shop,
        token,
        marker + '.jpg',
        bytes,
        http,
      )
      await unchanged()
      const op: Intent = { kind: 'attach', marker, key: image.key, id: null }
      try {
        op.id = mediaId.parse(
          await createProductImage(
            shop,
            token,
            product,
            url,
            marker,
            guarded(op),
          ),
        )
        await save()
      } catch (error) {
        if (error instanceof ShopifyImageRefused) {
          state.pending = null
          state.complete = true
          state.review = ''
          await save()
        }
        throw error
      }
      await finishPending()
    }
    if (!inOrder()) {
      await unchanged()
      const ids = desired().map((id) => id ?? hold())
      const op: Intent = { kind: 'order', ids, job: null }
      op.job = await draftApi(shop, token, guarded(op)).reorder(
        product,
        ids,
        nodes.map((n) => n.id),
      )
      await save()
      await finishPending()
    }
  }
  await unchanged()
  if (!inOrder() || (confirmation && obsolete().includes(confirmation))) hold()
  state.complete = true
  await save()
  return { status: 'synced', retained: obsolete() }
}
