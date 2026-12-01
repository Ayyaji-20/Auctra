import { z } from 'zod'

export const publicHomeQuerySchema = z
  .object({
    location: z
      .string()
      .trim()
      .min(1, { message: 'Must contain between 1 and 10 characters.' })
      .max(60, { message: 'Must contain between 1 and characters.' })
      .optional()
  })
  .strict()

export type PublicHomeQuery = z.infer<typeof publicHomeQuerySchema>
