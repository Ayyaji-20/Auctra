import { z } from 'zod'

export const reviewCaseActivityQuerySchema = z.object({
  subjectKind: z.enum(['PROPERTY', 'AUCTION']),
  cursor: z.string().min(1).max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20)
})
