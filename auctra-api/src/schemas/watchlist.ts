import { z } from 'zod'

// Params for PUT and DELETE /api/v1/me/watchlist/:propertyPublicId
export const watchlistPropertyParamsSchema = z.object({
  propertyPublicId: z
    .string({ error: 'Property Public Id is required' })
    .uuid('Property Public Id must be a valid UUID')
})
