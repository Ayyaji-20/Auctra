import { z } from 'zod'

export const websiteStateSchema = z.enum([
  'NOT_PUBLISHED',
  'PUBLISHED',
  'REMOVED'
])

export const catalogueAuctionStatusSchema = z.enum([
  'DRAFT',
  'SCHEDULED',
  'OPEN',
  'CLOSED',
  'CANCELLED'
])

export const cataloguePublicIdParamSchema = z.object({
  publicId: z.string().uuid()
})
