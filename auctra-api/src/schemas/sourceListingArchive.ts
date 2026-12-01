import { z } from 'zod'

export const archiveSourceListingBodySchema = z
  .object({
    version: z.number().int().positive(),
    reason: z.string().min(1).max(2000)
  })
  .strict()
