import { z } from 'zod'
import { contractVersionField, isoUtcTimestampSchema } from './common'
import { type EnvelopeResult } from './errors'
import { parseEnvelope } from './validate'

export const completeRunRequestSchema = z.object({
  contractVersion: contractVersionField,
  endedAt: isoUtcTimestampSchema,
  lastSequence: z.number().int().min(0),
  discoveredCount: z.number().int().min(0),
  submittedRecordCount: z.number().int().min(0),
  locallyRejectedCount: z.number().int().min(0),
  isComplete: z.boolean()
})

export type CompleteRunRequest = z.infer<typeof completeRunRequestSchema>

export function parseCompleteRunRequest(
  value: unknown
): EnvelopeResult<CompleteRunRequest> {
  return parseEnvelope(value, completeRunRequestSchema)
}
