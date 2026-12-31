import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { PublishedNode } from '../../extensions/shopify/published-media'

export const mediaId = z
  .string()
  .regex(/^gid:\/\/shopify\/MediaImage\/[1-9]\d*$/)
  .max(200)
const entry = z.object({ id: z.string(), hash: z.string() })
const intent = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('attach'),
    key: z.string(),
    marker: z.uuid(),
    id: mediaId.nullable(),
  }),
  z.object({
    kind: z.literal('label'),
    id: mediaId,
    key: z.string(),
    marker: z.uuid(),
    file: z.string(),
  }),
  z.object({
    kind: z.literal('order'),
    ids: z.array(mediaId),
    job: z.string().nullable(),
  }),
  z.object({ kind: z.literal('detach'), id: mediaId }),
])
export const publishedState = z.strictObject({
  marker: z.uuid().nullable(),
  managed: z.array(z.object({ id: mediaId, key: z.string() })).max(100),
  before: z.array(entry).min(1).max(100),
  pending: intent.nullable(),
  selection: z.string(),
  review: z.string(),
  authority: z.string(),
  confirmation: mediaId.nullable(),
  complete: z.boolean(),
})
export type PublishedState = z.infer<typeof publishedState>
export type Intent = z.infer<typeof intent>

export function changed(): never {
  throw new Error('SHOPIFY_MEDIA_CHANGED')
}
export function pending(): never {
  throw new Error('SHOPIFY_MEDIA_PENDING')
}
export function hold(): never {
  throw new Error('SHOPIFY_MEDIA_REVIEW')
}
export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
export function ready(n: PublishedNode) {
  return (
    n.mediaContentType === 'IMAGE' && n.status === 'READY' && !!n.image?.url
  )
}
export function snapshot(nodes: PublishedNode[]) {
  return nodes.map((n) => ({
    id: n.id,
    hash: digest([
      n.mediaContentType,
      n.alt,
      n.updatedAt,
      n.status,
      n.image?.url,
    ]),
  }))
}
type Snapshot = PublishedState['before']
export function same(a: Snapshot, b: Snapshot) {
  return (
    a.length === b.length &&
    a.every((e, i) => e.id === b[i].id && e.hash === b[i].hash)
  )
}
export function ordered(before: Snapshot, ids: string[]) {
  const front = ids.map((id) => before.find((n) => n.id === id) ?? changed())
  return [...front, ...before.filter((n) => !ids.includes(n.id))]
}

// New manually added files can be acknowledged by a fresh review. A changed
// managed file cannot: even an unchanged ID might now point to a replacement.
export function checkManaged(s: PublishedState, nodes: PublishedNode[]) {
  const now = snapshot(nodes)
  if (
    new Set(s.managed.map((m) => m.id)).size !== s.managed.length ||
    new Set(s.managed.map((m) => m.key)).size !== s.managed.length
  )
    hold()
  for (const { id } of s.managed) {
    const image = nodes.find((n) => n.id === id)
    if (
      !image ||
      !ready(image) ||
      !s.before.some(
        (n) => n.id === id && n.hash === now.find((x) => x.id === id)?.hash,
      )
    )
      changed()
  }
}

// Reconcile exactly one already journaled mutation. Never infer ownership
// from position, label text alone, or a gap in the previous list.
export function reconcile(
  s: PublishedState,
  nodes: PublishedNode[],
): Intent | null {
  const op = s.pending
  if (!op) return null
  const now = snapshot(nodes)
  const before = s.before
  const without = (list: Snapshot, id: string) =>
    list.filter((n) => n.id !== id)
  switch (op.kind) {
    case 'attach': {
      const added = nodes.filter((n) => !before.some((b) => b.id === n.id))
      if (!added.length && same(before, now)) pending()
      const image = added[0]
      if (
        added.length !== 1 ||
        !same(before, without(now, image.id)) ||
        image.alt !== op.marker ||
        (op.id && image.id !== op.id) ||
        !mediaId.safeParse(image.id).success ||
        nodes[0].id !== before[0].id
      )
        changed()
      if (image.status === 'FAILED') hold()
      if (!ready(image)) pending()
      return {
        kind: 'label',
        id: image.id,
        key: op.key,
        marker: op.marker,
        file: digest(image.image?.url),
      }
    }
    case 'label': {
      const image = nodes.find((n) => n.id === op.id)
      if (
        !image ||
        !ready(image) ||
        digest(image.image?.url) !== op.file ||
        !same(without(before, op.id), without(now, op.id)) ||
        now.findIndex((n) => n.id === op.id) !==
          before.findIndex((n) => n.id === op.id)
      )
        changed()
      if (image.alt === op.marker) pending()
      if (image.alt) changed()
      s.managed.push({ id: op.id, key: op.key })
      break
    }
    case 'order':
      if (same(before, now)) pending()
      if (!same(ordered(before, op.ids), now)) changed()
      break
    case 'detach':
      if (same(before, now)) pending()
      if (!same(without(before, op.id), now)) changed()
      s.managed = s.managed.filter((m) => m.id !== op.id)
  }
  return null
}

// Only after the operator has drained every outstanding request and the
// caller has reviewed the new snapshot. Never reclassify manual images.
export function afterReconciliation(s: PublishedState, nodes: PublishedNode[]) {
  const op = s.pending
  const prior = s.before
  const now = snapshot(nodes)
  if (op?.kind === 'detach' && !now.some((n) => n.id === op.id)) {
    s.managed = s.managed.filter((m) => m.id !== op.id)
  }
  checkManaged(s, nodes)
  s.pending = null
  s.before = now
  if (op?.kind === 'attach') {
    const matches = nodes.filter((n) => n.alt === op.marker)
    if (matches.length > 1) hold()
    const candidate = matches[0]
    if (candidate) {
      if (
        (op.id && candidate.id !== op.id) ||
        prior.some((m) => m.id === candidate.id) ||
        nodes[0].id === candidate.id
      )
        hold()
      // Use the ordinary attach reconciler next, including the marker,
      // readiness, returned ID and existing cover checks.
      s.before = now.filter((n) => n.id !== candidate.id)
      s.pending = op
    } else if (
      op.id
        ? nodes.some((n) => n.id === op.id)
        : nodes.some((n) => !prior.some((p) => p.id === n.id))
    ) {
      // An unknown ID might be the accepted upload with an edited label.
      // A store-wide resume alone cannot resolve this file's identity.
      hold()
    }
  }
  if (op?.kind === 'label') {
    const candidate = nodes.find((n) => n.id === op.id)
    if (candidate) {
      if (!ready(candidate) || digest(candidate.image?.url) !== op.file) hold()
      if (candidate.alt === op.marker) return op
      if (candidate.alt) changed()
      s.managed.push({ id: op.id, key: op.key })
    }
  }
  return undefined
}
