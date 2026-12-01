import { z } from 'zod'
import { assetClassSchema } from '../modules/ingestion/contracts/v1/common'

export const idParamSchema = z.object({
  id: z.string().uuid()
})

export const candidateStatusSchema = z.enum([
  'VALID',
  'INVALID',
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'DUPLICATE'
])

export type CandidateStatusValue = z.infer<typeof candidateStatusSchema>

export const observationResolutionSchema = z.enum([
  'NEW_UNLINKED',
  'NEW_BOOTSTRAPPED',
  'EXISTING_UNCHANGED',
  'EXISTING_CHANGED',
  'REACTIVATED'
])

export type ObservationResolutionValue = z.infer<
  typeof observationResolutionSchema
>

export const paginationQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(0).max(100).optional()
})

export const crawlRunIdParamSchema = z.object({
  crawlRunId: z.string().uuid()
})

export const batchIdParamSchema = crawlRunIdParamSchema.extend({
  batchId: z.string().min(1).max(120)
})

export const crawlRunStatusSchema = z.enum([
  'STARTED',
  'RECEIVING',
  'COMPLETED',
  'FAILED'
])

export const listRunsQuerySchema = paginationQuerySchema.extend({
  sourceId: z.string().uuid().optional(),
  scraperId: z.string().uuid().optional(),
  status: crawlRunStatusSchema.optional(),
  startedAfter: z.string().datetime().optional(),
  startedBefore: z.string().datetime().optional()
})

export const listOperationsCandidatesQuerySchema = paginationQuerySchema.extend(
  {
    status: candidateStatusSchema.optional(),
    sourceId: z.string().uuid().optional(),
    crawlRunId: z.string().uuid().optional(),
    hasValidationErrors: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    observedAfter: z.string().datetime().optional(),
    observedBefore: z.string().datetime().optional(),
    resolution: observationResolutionSchema.optional(),
    assetClass: assetClassSchema.optional()
  }
)

export const listIngestionCandidatesQuerySchema = paginationQuerySchema.extend({
  status: candidateStatusSchema.optional(),
  recordKey: z.string().min(1).max(160).optional()
})

export const versionBodySchema = z.object({
  version: z.number().int().positive()
})
