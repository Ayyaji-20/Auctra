import { z } from 'zod'

export const propertyDocumentReviewBodySchema = z.discriminatedUnion(
  'decision',
  [
    z
      .object({
        decision: z.literal('APPROVE'),
        version: z.number().int().positive(),
        isPublic: z.boolean()
      })
      .strict(),
    z
      .object({
        decision: z.literal('REJECT'),
        version: z.number().int().positive(),
        reason: z.string().trim().min(1).max(500)
      })
      .strict()
  ]
)

export type PropertyDocumentReviewBody = z.infer<
  typeof propertyDocumentReviewBodySchema
>
