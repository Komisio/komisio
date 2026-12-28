import { z } from 'zod'
export const agreementSuggestion = z.strictObject({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(12000),
  questions: z.array(z.string().trim().min(1).max(500)).max(10),
})
export type AgreementSuggestion = z.infer<typeof agreementSuggestion>
