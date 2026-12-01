import { describe, expect, it } from 'vitest'
import {
  ENVELOPE_ERROR_CODES,
  V1_LIMITS,
  buildBatchResponseData,
  parseBatchRequest
} from '../../../../src/modules/ingestion/contracts/v1'
import { loadFixture, loadFixtureById } from './helpers'

describe('ingestion contract v1 batch validation', () => {
  it('accepts a valid single-record batch fixture', () => {
    const batch = loadFixtureById('batch.valid-single-record')
    const result = parseBatchRequest(batch)
    expect(result.ok).toBe(true)
  })

  it('accepts a mixed batch and reports per-record validity', () => {
    const batch = loadFixtureById('batch.valid-mixed-records')
    const result = parseBatchRequest(batch)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.data.recordResults).toHaveLength(2)
      expect(result.data.recordResults[0]?.status).toBe('VALID')
      expect(result.data.recordResults[1]?.status).toBe('INVALID')
    }
  })

  it('builds wiki-aligned mixed batch response data', () => {
    const batch = loadFixtureById('batch.valid-mixed-records')
    const parsed = parseBatchRequest(batch)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }

    const response = buildBatchResponseData({
      crawlRunId: '00000000-0000-4000-8000-000000000001',
      batchId: parsed.data.batchId,
      sequence: parsed.data.sequence,
      records: parsed.data.records,
      recordResults: parsed.data.recordResults
    })

    expect(response.status).toBe('ACCEPTED')
    expect(response.validCount).toBe(1)
    expect(response.invalidCount).toBe(1)
    expect(response.results[1]?.errors[0]?.code).toBe('INVALID_ENUM_VALUE')
    expect(response.results[1]?.errors[0]?.path).toBe('property.propertyType')
  })

  it('rejects duplicate recordKey within a batch', () => {
    const batch = loadFixtureById('batch.duplicate-record-key')
    const result = parseBatchRequest(batch)
    expect(result).toEqual({
      ok: false,
      code: ENVELOPE_ERROR_CODES.DUPLICATE_RECORD_KEY,
      details: expect.arrayContaining([
        expect.objectContaining({ path: 'records' })
      ])
    })
  })

  it('parses replay fixtures identically on second parse', () => {
    const batch = loadFixtureById('batch.replay-exact')
    const first = parseBatchRequest(batch)
    const second = parseBatchRequest(batch)
    expect(second).toEqual(first)
  })

  it('rejects batches above the record limit', () => {
    const template = loadFixture(
      'fixtures/record.valid-baanknet-stable-id.json'
    ) as Record<string, unknown>
    const records = Array.from(
      { length: V1_LIMITS.maxBatchRecords + 1 },
      (_, index) => ({
        ...template,
        recordKey: `BAANKNET:BN${index}`,
        sourceRecordId: `BN${index}`
      })
    )

    const result = parseBatchRequest({
      contractVersion: '1.0',
      batchId: 'oversized-batch',
      sequence: 1,
      records
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe(ENVELOPE_ERROR_CODES.PAYLOAD_TOO_LARGE)
    }
  })

  it('rejects oversized request bodies', () => {
    const batch = loadFixtureById('batch.valid-single-record')
    const result = parseBatchRequest(batch, {
      bodyBytes: V1_LIMITS.maxBodyBytes + 1
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe(ENVELOPE_ERROR_CODES.PAYLOAD_TOO_LARGE)
    }
  })

  it('accepts an all-invalid batch when the envelope is valid', () => {
    const batch = loadFixtureById('batch.all-invalid-records')
    const result = parseBatchRequest(batch)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(
        result.data.recordResults.every((entry) => entry.status === 'INVALID')
      ).toBe(true)
    }
  })
})
