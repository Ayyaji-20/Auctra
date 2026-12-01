import { z } from 'zod'
import { contractVersionField, isoUtcTimestampSchema } from './common'
import { type EnvelopeResult } from './errors'
import { parseEnvelope } from './validate'

export const failRunRequestSchema = z
  .object({
    contractVersion: contractVersionField,
    endedAt: isoUtcTimestampSchema,
    lastAttemptedSequence: z.number().int().min(0),
    lastAcknowledgedSequence: z.number().int().min(0),
    error: z.object({
      code: z.string().min(1).max(120),
      message: z.string().min(1),
      retryable: z.boolean()
    })
  })
  .refine(
    (data) => data.lastAttemptedSequence >= data.lastAcknowledgedSequence,
    {
      message:
        'lastAttemptedSequence must be greater than or equal to lastAcknowledgedSequence',
      path: ['lastAttemptedSequence']
    }
  )

export type FailRunRequest = z.infer<typeof failRunRequestSchema>

export function parseFailRunRequest(
  value: unknown
): EnvelopeResult<FailRunRequest> {
  return parseEnvelope(value, failRunRequestSchema)
}
