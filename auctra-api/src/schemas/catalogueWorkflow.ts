import { z } from 'zod'
import { catalogueAuctionStatusSchema } from './catalogue'
import { paginationQuerySchema } from './shared'

export const catalogueWorkflowQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).max(200).optional(),
  auctionDateFrom: z.string().trim().min(1).max(40).optional(),
  auctionDateTo: z.string().trim().min(1).max(40).optional(),
  bankName: z.string().trim().min(1).max(200).optional(),
  city: z.string().trim().min(1).max(120).optional(),
  platform: z.string().trim().min(1).max(80).optional(),
  status: catalogueAuctionStatusSchema.optional(),
  desk: z
    .enum([
      'all',
      'awaiting',
      'ready',
      'published',
      'unpublished',
      'archived',
      'rejected'
    ])
    .optional(),
  propertyType: z.string().trim().min(1).max(80).optional(),
  sort: z.enum(['updatedAt', 'auctionStartsAt', 'nextAuctionAt']).optional()
})
