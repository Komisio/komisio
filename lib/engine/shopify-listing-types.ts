import { z } from 'zod'
import { language } from './storefront-types'

export const listingFields = [
  'title',
  'description',
  'brand',
  'size',
  'material',
  'condition',
  'tags',
  'seoTitle',
  'seoDescription',
] as const
const field = z.enum(listingFields)
export type ListingField = z.infer<typeof field>
const base = {
  tenantId: z.uuid().toLowerCase(),
  itemId: z.guid().toLowerCase(),
  activation: z.uuid(),
  version: z.int().positive(),
  gallery: z.int().nonnegative(),
  language,
}
export const listingCommand = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('review') }),
  z.strictObject({
    ...base,
    action: z.literal('apply'),
    review: z.string().regex(/^[a-f0-9]{64}$/),
    choices: z
      .partialRecord(field, z.enum(['keep', 'write']))
      .refine((v) => Object.keys(v).length > 0),
  }),
])
export type ListingTarget = z.infer<typeof listingCommand>
export type Choices = Partial<Record<ListingField, 'keep' | 'write'>>
export type ListingReview = {
  review: string
  rows: {
    field: ListingField
    current: string
    proposed: string
    conflict: boolean
    competing: boolean
    locked: boolean
  }[]
}
