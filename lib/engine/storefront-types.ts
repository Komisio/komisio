import { z } from 'zod'
import type { Locale } from '../i18n'

export const language = z.enum([
  'sv',
  'en',
  'de',
  'no',
  'dk',
  'fi',
  'es',
  'it',
] satisfies Locale[])
export const fieldLimits = {
  title: 255,
  description: 5000,
  brand: 120,
  size: 80,
  condition: 120,
  material: 250,
  tags: 1238,
  seoTitle: 70,
  seoDescription: 160,
}
export type StorefrontField = keyof typeof fieldLimits | `alt:${string}`
export function maxLength(field: StorefrontField) {
  return field in fieldLimits
    ? fieldLimits[field as keyof typeof fieldLimits]
    : 250
}
const field = z.union([
  z.enum(Object.keys(fieldLimits) as (keyof typeof fieldLimits)[]),
  z.templateLiteral(['alt:', z.guid()]),
])
const text = z
  .string()
  .refine(
    (value) =>
      !!value.trim() &&
      !/[<>\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value.replaceAll('\n', '')),
  )
const tags = z
  .array(
    text.refine((v) => [...v].length <= 60).refine((v) => !/[,\n]/.test(v)),
  )
  .min(1)
  .max(20)
  .refine(
    (v) => new Set(v.map((t) => t.trim().toLowerCase())).size === v.length,
  )
const value = z.union([
  text.refine((v) => [...v].length <= 5000),
  tags,
  z.null(),
])
const inherit = z.strictObject({ inherit: z.literal(true) })
type Value = z.infer<typeof value>
type Update = Value | z.infer<typeof inherit>
export function inherits(v: Update | undefined) {
  return v === undefined || (!!v && typeof v === 'object' && !Array.isArray(v))
}
export type Fields = Partial<Record<StorefrontField, Value>>
export type Updates = Partial<
  Record<Locale, Partial<Record<StorefrontField, Update>>>
>
export type Documents = Partial<Record<Locale, Fields>>
export function validField(key: StorefrontField, v: Update) {
  if (v === null || inherits(v)) return true
  if (key === 'tags') return tags.safeParse(v).success
  return (
    typeof v === 'string' &&
    [...v].length <= maxLength(key) &&
    (key === 'description' || !v.includes('\n')) &&
    text.safeParse(v).success
  )
}
function validFields(fields: Partial<Record<StorefrontField, Update>>) {
  return Object.entries(fields).every(
    ([key, v]) => v !== undefined && validField(key as StorefrontField, v),
  )
}
const fields = z.partialRecord(field, value).refine(validFields)
const changes = z
  .partialRecord(
    language,
    z
      .partialRecord(field, z.union([value, inherit]))
      .refine((v) => Object.keys(v).length > 0 && validFields(v)),
  )
  .refine((v) => Object.keys(v).length > 0)
const revision = z.number().int().min(0).max(2147483646)
export const storefrontState = z.strictObject({
  activation: z.uuid(),
  suggestions: z.literal(true).optional(),
  listingLanguage: language.optional(),
  version: revision,
  documents: z.partialRecord(language, fields),
  fallback: language,
  galleryRevision: revision,
  photoIds: z.array(z.guid()).max(20),
})
export type StorefrontState = z.infer<typeof storefrontState>
export const storefrontCommand = z.strictObject({
  activation: z.uuid(),
  tenantId: z.uuid(),
  itemId: z.guid(),
  requestId: z.uuid(),
  expected: revision,
  gallery: revision,
  changes,
})

export function applyUpdates(base: Documents, patch: Updates): Documents {
  const next = { ...base }
  for (const code of Object.keys(patch) as Locale[]) {
    const updated = { ...base[code] }
    for (const [key, v] of Object.entries(patch[code] ?? {})) {
      if (inherits(v)) delete updated[key as StorefrontField]
      else updated[key as StorefrontField] = v as Value
    }
    next[code] = updated
  }
  return next
}
export function storefrontValue(
  docs: Documents,
  language: Locale,
  base: Locale,
  field: StorefrontField,
) {
  const own = docs[language]?.[field]
  return own === undefined ? docs[base]?.[field] : own
}
export function asText(value: Value | undefined) {
  return Array.isArray(value) ? value.join(', ') : (value ?? '')
}
export function fieldValue(key: StorefrontField, raw: string) {
  const trimmed = raw.trim()
  if (!trimmed) return null
  return key === 'tags' ? trimmed.split(',').map((t) => t.trim()) : trimmed
}
