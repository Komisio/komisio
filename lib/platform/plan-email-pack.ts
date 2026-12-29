import { brotliDecompressSync } from 'node:zlib'
import { z } from 'zod'

// Trusted operator input only. Read once per job, never from tenant settings.
// The only supported substitutions are single-pass scalar replacements.
const field = z
  .string()
  .min(1)
  .max(64000)
  .refine(
    (value) =>
      !value
        .replace(
          /\{\{(?:store|date|shortDate|deadline|timestamp|days|price|url)\}\}/g,
          '',
        )
        .includes('{{'),
  )
const template = z.strictObject({
  subject: field.refine((s) => !/[\r\n]/.test(s)),
  text: field,
  html: field,
})
const pack = z.strictObject({
  version: z.literal(1),
  templates: z
    .record(
      z
        .string()
        .regex(
          /^[a-z]{2}\.(?:trial_(?:start|month|week|tomorrow|today|ended)|first_charge|grace_week)\.(?:price|country)$/,
        ),
      template,
    )
    .refine((values) => Object.keys(values).length > 0),
  images: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
        content: z.base64().max(80000).startsWith('iVBORw0KGgo'),
      }),
    )
    .max(4)
    .default([]),
})
export type PlanEmailPack = z.infer<typeof pack>

export function loadPlanEmailPack(source?: string): PlanEmailPack | null {
  if (!source) return null
  try {
    if (source.length > 128 * 1024) throw new Error()
    const bytes = brotliDecompressSync(Buffer.from(source, 'base64'), {
      maxOutputLength: 2 * 1024 * 1024,
    })
    const parsed = pack.parse(JSON.parse(bytes.toString('utf8')))
    const ids = new Set(parsed.images.map((image) => image.id))
    if (ids.size !== parsed.images.length) throw new Error()
    for (const [key, message] of Object.entries(parsed.templates)) {
      if (
        !message.text.includes('{{url}}') ||
        !message.html.includes('{{url}}')
      )
        throw new Error()
      if (
        key.endsWith('.country') &&
        JSON.stringify(message).includes('{{price}}')
      )
        throw new Error()
      for (const match of message.html.matchAll(/cid:([a-z0-9-]+)/g))
        if (!ids.has(match[1])) throw new Error()
    }
    return parsed
  } catch {
    // A parse error can contain both source text and binary data.
    throw new Error('Invalid KOMISIO_PLAN_EMAIL template bundle')
  }
}
