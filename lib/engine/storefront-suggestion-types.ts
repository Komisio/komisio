import { z } from 'zod'
import {
  asText,
  language,
  storefrontValue,
  type StorefrontState,
} from './storefront-types'

export const facts = ['brand', 'size', 'condition', 'material'] as const
export const outputs = [
  'title',
  'description',
  'tags',
  'seoTitle',
  'seoDescription',
] as const
export type Fact = (typeof facts)[number]
export type Output = (typeof outputs)[number]
const distinct = (list: string[]) => new Set(list).size === list.length
export const suggestionCommand = z.strictObject({
  operation: z.enum(['suggest', 'check']),
  tenantId: z.uuid(),
  itemId: z.guid(),
  requestId: z.uuid(),
  selection: z.strictObject({
    activation: z.uuid(),
    expected: z.int().nonnegative(),
    gallery: z.int().nonnegative(),
    language,
    photoIds: z.array(z.guid()).min(1).max(3).refine(distinct),
    facts: z.array(z.enum(facts)).max(facts.length).refine(distinct),
  }),
})
export type SuggestionCommand = z.infer<typeof suggestionCommand>
export function factValue(
  state: StorefrontState,
  lang: SuggestionCommand['selection']['language'],
  key: Fact,
) {
  return asText(storefrontValue(state.documents, lang, state.fallback, key))
}
export type Suggestion = {
  fields: Partial<Record<Output, string>>
  issues: { key: 'category' | 'color' | 'pattern'; values: string[] }[]
  needsMaterial: boolean
}
