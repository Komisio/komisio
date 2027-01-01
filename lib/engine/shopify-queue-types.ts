import { z } from 'zod'
import { listingFields } from './shopify-listing-types'

export const queueStates = [
  'waiting',
  'approved',
  'running',
  'done',
  'held',
  'retry',
  'cancelled',
] as const
const status = z.enum(queueStates)
const reason = z.enum([
  'changed',
  'media',
  'connection',
  'uncertain',
  'incomplete',
  'unverified',
])
export type QueueReason = z.infer<typeof reason>
export const queueRow = z.object({
  itemId: z.guid(),
  step: z.int().nonnegative(),
  version: z.int().positive(),
  title: z.string().nullable(),
  state: status,
  reason: reason.nullable(),
  mine: z.boolean(),
})
export type QueueRow = z.infer<typeof queueRow>
export type QueueFilter = 'all' | QueueRow['state']
const tenantId = z.uuid().toLowerCase()
const target = {
  tenantId,
  itemId: z.guid().toLowerCase(),
  step: z.int().nonnegative(),
}
export const queueChoices = z.partialRecord(
  z.enum(listingFields),
  z.enum(['keep', 'write']),
)
export const queueCommand = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('page'),
    tenantId,
    after: z.guid().nullable(),
    filter: z.enum(['all', ...queueStates]),
  }),
  z.strictObject({
    action: z.literal('compare'),
    ...target,
    version: z.int().positive(),
  }),
  z.strictObject({
    action: z.literal('approve'),
    ...target,
    review: z.string().regex(/^[a-f0-9]{64}$/),
    choices: queueChoices,
  }),
  z.strictObject({ action: z.literal('run'), ...target }),
  z.strictObject({ action: z.literal('cancel'), ...target }),
])
