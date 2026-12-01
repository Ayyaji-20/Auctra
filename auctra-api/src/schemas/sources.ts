import { z } from 'zod'

export const createSourceBodySchema = z.object({
  name: z.string().min(1).max(150),
  baseUrl: z.string().url(),
  description: z.string().max(2000).optional()
})
