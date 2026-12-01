import { z } from 'zod'

export const listLocationsQuerySchema = z
  .object({
    q: z
      .string()
      .trim()
      .min(1, { message: 'Must contain between 1 and 60 characters.' })
      .max(60, { message: 'Must contain between 1 and 60 characters.' })
      .optional()
  })
  .strict()

export type ListLocationsQuery = z.infer<typeof listLocationsQuerySchema>
