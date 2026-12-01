import { z } from 'zod'
import { NEWSLETTER_CONFIG } from '../config/newsletter'
import { assetClassSchema } from '../modules/ingestion/contracts/v1/common'

const intervalDaysSchema = z.coerce
  .number()
  .int()
  .min(NEWSLETTER_CONFIG.minIntervalDays)
  .max(NEWSLETTER_CONFIG.maxIntervalDays)

export const newsletterCriterionFilterSchema = z
  .object({
    city: z.string().trim().min(1).max(500).optional(),
    stateCode: z.string().trim().min(1).max(500).optional(),
    locality: z.string().trim().min(1).max(500).optional(),
    propertyType: z.string().trim().min(1).max(50).optional(),
    assetClass: assetClassSchema.optional(),
    reservePriceMin: z.coerce.number().nonnegative().optional(),
    reservePriceMax: z.coerce.number().nonnegative().optional(),
    rooms: z.coerce.number().int().min(0).optional(),
    furnishing: z.string().trim().min(1).max(500).optional(),
    upcomingOnly: z.boolean().optional()
  })
  .strict()

export type NewsletterCriterionFilters = z.infer<
  typeof newsletterCriterionFilterSchema
>

export const storedNewsletterCriterionFilterSchema = z.object(
  newsletterCriterionFilterSchema.shape
)

export const createSubscriptionBodySchema = z.object({
  criteria: z
    .array(
      z.object({
        filters: newsletterCriterionFilterSchema
      })
    )
    .min(1, 'At least one search criterion is required')
    .max(
      NEWSLETTER_CONFIG.maxCriteriaPerSubscription,
      `Cannot exceed ${NEWSLETTER_CONFIG.maxCriteriaPerSubscription} criteria`
    ),
  intervalDays: intervalDaysSchema.default(
    NEWSLETTER_CONFIG.defaultIntervalDays
  ),
  timezone: z.string().trim().default(NEWSLETTER_CONFIG.defaultTimezone),
  consent: z.boolean().refine((val): val is true => val === true, {
    message: 'Consent is required to subscribe'
  }),
  consentSource: z.string().trim().optional()
})

export const updateFrequencyBodySchema = z.object({
  intervalDays: intervalDaysSchema
})

export const addCriterionBodySchema = z.object({
  filters: newsletterCriterionFilterSchema
})

export const updateCriterionBodySchema = z
  .object({
    status: z.enum(['ENABLED', 'DISABLED']).optional(),
    filters: newsletterCriterionFilterSchema.optional()
  })
  .refine((body) => body.status !== undefined || body.filters !== undefined, {
    message: 'Provide a status or filters to update'
  })

export const unsubscribeBodySchema = z.object({
  token: z.string().min(1, 'Unsubscribe token is required')
})

export const criterionParamsSchema = z.object({
  id: z.string().uuid()
})

export const triggerBodySchema = z
  .object({
    subscriptionId: z.string().uuid().optional()
  })
  .optional()

export const newsletterProcessingJobSchema = z.object({
  subscriptionId: z.string().uuid(),
  periodStart: z.string().datetime(),
  /** Manual trigger: send even if the schedule has already moved past this period. */
  force: z.boolean().optional()
})

export const newsletterEmailJobSchema = z.object({
  emailJobId: z.string().uuid(),
  runId: z.string().uuid(),
  subscriptionId: z.string().uuid(),
  periodStart: z.string().datetime(),
  force: z.boolean().optional()
})

/** Properties the processing job selected, stored on the email job so the email sends exactly these. */
export const newsletterSelectedPropertySchema = z.object({
  id: z.string(),
  publicId: z.string(),
  title: z.string().nullable(),
  city: z.string(),
  locality: z.string().nullable(),
  propertyTypeCode: z.string(),
  publicSnapshotVersion: z.number().int(),
  status: z.string(),
  rooms: z.number().nullable(),
  reservePrice: z.string().nullable(),
  auctionStartsAt: z.string().datetime().nullable(),
  photoUrls: z.array(z.string())
})

export const newsletterEmailSelectionSchema = z.object({
  selectedProperties: z.array(newsletterSelectedPropertySchema)
})
