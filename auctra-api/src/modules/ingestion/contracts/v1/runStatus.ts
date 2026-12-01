import { z } from 'zod'
import { contractVersionField, crawlRunModeSchema } from './common'
import { V1_LIMITS } from './limits'

export const crawlRunCloseResponseDataSchema = z.object({
  crawlRunId: z.string().uuid(),
  clientRunId: z.string(),
  contractVersion: contractVersionField,
  mode: crawlRunModeSchema,
  status: z.enum(['STARTED', 'RECEIVING', 'COMPLETED', 'FAILED']),
  isComplete: z.boolean(),
  lastAcceptedSequence: z.number().int().min(0),
  receivedCount: z.number().int().min(0),
  validCount: z.number().int().min(0),
  invalidCount: z.number().int().min(0),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  lastBatchAt: z.string().nullable(),
  failureCode: z.string().nullable(),
  failureSummary: z.string().nullable(),
  limits: z.object({
    maxBatchRecords: z.literal(V1_LIMITS.maxBatchRecords),
    maxBodyBytes: z.literal(V1_LIMITS.maxBodyBytes)
  })
})

export type CrawlRunCloseResponseData = z.infer<
  typeof crawlRunCloseResponseDataSchema
>
