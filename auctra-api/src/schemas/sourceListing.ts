import { z } from 'zod'
import { LISTING_FIELD_MAX } from '../modules/catalogue/listingFieldLimits'
import { paginationQuerySchema } from './shared'

export const sourceListingStatusSchema = z.enum([
  'ACTIVE',
  'STALE_CANDIDATE',
  'ARCHIVED'
])

export const listOperationsSourceListingsQuerySchema =
  paginationQuerySchema.extend({
    status: sourceListingStatusSchema.default('STALE_CANDIDATE'),
    sourceId: z.string().uuid().optional(),
    staleSinceRunId: z.string().uuid().optional(),
    city: z.string().min(1).max(LISTING_FIELD_MAX.city).optional()
  })
