import { z } from 'zod'
import { contractVersionField, recordResultStatusSchema } from './common'
import {
  ENVELOPE_ERROR_CODES,
  type EnvelopeResult,
  type RecordValidationResult
} from './errors'
import { V1_LIMITS } from './limits'
import { checkRecord, type IngestionRecord } from './record'
import { envelopeFailure, parseEnvelope } from './validate'

export const batchRequestSchema = z.object({
  contractVersion: contractVersionField,
  batchId: z.string().min(1).max(120),
  sequence: z.number().int().min(1),
  records: z.array(z.unknown()).min(1)
})

export const batchRecordResultSchema = z.object({
  recordKey: z.string(),
  status: recordResultStatusSchema,
  errors: z.array(
    z.object({
      code: z.string(),
      path: z.string(),
      message: z.string()
    })
  )
})

export const batchResponseDataSchema = z.object({
  crawlRunId: z.string().uuid(),
  batchId: z.string(),
  sequence: z.number().int().min(1),
  status: z.literal('ACCEPTED'),
  recordCount: z.number().int().min(0),
  validCount: z.number().int().min(0),
  invalidCount: z.number().int().min(0),
  results: z.array(batchRecordResultSchema)
})

export type BatchRequest = z.infer<typeof batchRequestSchema>
export type BatchResponseData = z.infer<typeof batchResponseDataSchema>

export type ParsedBatchRequest = BatchRequest & {
  recordResults: RecordValidationResult[]
  /** Same order as `records`; null where the record did not match the schema. */
  parsedRecords: (IngestionRecord | null)[]
}

export type ParseBatchOptions = {
  bodyBytes?: number
}

// used to parse the batch request
export function parseBatchRequest(
  value: unknown,
  options: ParseBatchOptions = {}
): EnvelopeResult<ParsedBatchRequest> {
  const versionChecked = parseEnvelope(value, batchRequestSchema)
  if (!versionChecked.ok) {
    return versionChecked
  }

  const data = versionChecked.data

  if (
    options.bodyBytes !== undefined &&
    options.bodyBytes > V1_LIMITS.maxBodyBytes
  ) {
    return envelopeFailure(ENVELOPE_ERROR_CODES.PAYLOAD_TOO_LARGE, [
      {
        path: 'records',
        message: `Request body exceeds ${V1_LIMITS.maxBodyBytes} bytes`
      }
    ])
  }

  if (data.records.length > V1_LIMITS.maxBatchRecords) {
    return envelopeFailure(ENVELOPE_ERROR_CODES.PAYLOAD_TOO_LARGE, [
      {
        path: 'records',
        message: `Batch exceeds ${V1_LIMITS.maxBatchRecords} records`
      }
    ])
  }

  const checked = data.records.map(checkRecord)

  const seenKeys = new Set<string>()
  for (const { record } of checked) {
    const recordKey = record?.recordKey
    if (recordKey) {
      if (seenKeys.has(recordKey)) {
        return envelopeFailure(ENVELOPE_ERROR_CODES.DUPLICATE_RECORD_KEY, [
          {
            path: 'records',
            message: `Duplicate recordKey: ${recordKey}`
          }
        ])
      }
      seenKeys.add(recordKey)
    }
  }

  return {
    ok: true,
    data: {
      ...data,
      recordResults: checked.map((entry) => entry.result),
      parsedRecords: checked.map((entry) => entry.record)
    }
  }
}

// this is used to build the batch response data that is stored in IngestionBatch.responseBody
export function buildBatchResponseData(input: {
  crawlRunId: string
  batchId: string
  sequence: number
  recordResults: RecordValidationResult[]
  records: unknown[]
}): BatchResponseData {
  const results = input.recordResults.map((result, index) => {
    const record = input.records[index] as { recordKey?: string }
    return {
      recordKey: record.recordKey ?? `record.${index}`,
      status: result.status,
      errors: result.errors
    }
  })

  const validCount = results.filter((r) => r.status === 'VALID').length
  const invalidCount = results.length - validCount

  return {
    crawlRunId: input.crawlRunId,
    batchId: input.batchId,
    sequence: input.sequence,
    status: 'ACCEPTED',
    recordCount: results.length,
    validCount,
    invalidCount,
    results
  }
}

export function parseBatchResponseBody(value: unknown): BatchResponseData {
  const parsed = batchResponseDataSchema.safeParse(value)
  if (!parsed.success) {
    throw new Error('Stored batch response body is invalid')
  }
  return parsed.data
}
