import { z } from 'zod'
import {
  contractVersionField,
  crawlRunModeSchema,
  isoUtcTimestampSchema
} from './common'
import { type EnvelopeResult } from './errors'
import { V1_LIMITS } from './limits'
import { parseEnvelope } from './validate'

export const runStartRequestSchema = z.object({
  contractVersion: contractVersionField,
  clientRunId: z.string().min(1).max(120),
  mode: crawlRunModeSchema,
  scope: z.record(z.string(), z.unknown()),
  startedAt: isoUtcTimestampSchema,
  scraperVersion: z.string().min(1).max(120)
})

export const runStartResponseDataSchema = z.object({
  crawlRunId: z.string().uuid(),
  clientRunId: z.string(),
  contractVersion: contractVersionField,
  status: z.literal('STARTED'),
  lastAcceptedSequence: z.number().int().min(0),
  limits: z.object({
    maxBatchRecords: z.literal(V1_LIMITS.maxBatchRecords),
    maxBodyBytes: z.literal(V1_LIMITS.maxBodyBytes)
  })
})

export type RunStartRequest = z.infer<typeof runStartRequestSchema>
export type RunStartResponseData = z.infer<typeof runStartResponseDataSchema>

export function parseRunStartRequest(
  value: unknown
): EnvelopeResult<RunStartRequest> {
  return parseEnvelope(value, runStartRequestSchema)
}
