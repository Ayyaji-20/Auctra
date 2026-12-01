import { describe, expect, it } from 'vitest'
import { batchResponseDataSchema } from '../../../src/modules/ingestion/contracts/v1/batch'
import { runStartResponseDataSchema } from '../../../src/modules/ingestion/contracts/v1/runStart'
import { crawlRunCloseResponseDataSchema } from '../../../src/modules/ingestion/contracts/v1/runStatus'
import {
  completedReplay,
  parseStoredResponse
} from '../../../src/modules/ingestion/idempotencyRecord.service'

describe('idempotencyRecord.service', () => {
  const validResponse = {
    crawlRunId: '00000000-0000-4000-8000-000000000001',
    clientRunId: 'client-run-1',
    contractVersion: '1.0',
    status: 'STARTED',
    lastAcceptedSequence: 0,
    limits: {
      maxBatchRecords: 100,
      maxBodyBytes: 1_048_576
    }
  }

  it('parses a valid stored run-start response', () => {
    expect(
      parseStoredResponse(runStartResponseDataSchema, validResponse)
    ).toEqual(validResponse)
  })

  it('rejects corrupt stored replay bodies', () => {
    expect(() =>
      parseStoredResponse(runStartResponseDataSchema, {
        crawlRunId: 'not-a-uuid'
      })
    ).toThrow('Idempotency record is missing a valid replay response')
  })

  it('replays when request hash matches', () => {
    const hash = 'abc123'
    expect(
      completedReplay(
        runStartResponseDataSchema,
        { requestHash: hash, responseBody: validResponse },
        hash
      )
    ).toEqual(validResponse)
  })

  it('rejects replay when request hash differs', () => {
    expect(() =>
      completedReplay(
        runStartResponseDataSchema,
        { requestHash: 'old-hash', responseBody: validResponse },
        'new-hash'
      )
    ).toThrow('Idempotency key was already used with a different request')
  })

  it('parses and replays stored batch responses', () => {
    const batchResponse = {
      crawlRunId: '00000000-0000-4000-8000-000000000001',
      batchId: 'batch-001',
      sequence: 1,
      status: 'ACCEPTED' as const,
      recordCount: 1,
      validCount: 1,
      invalidCount: 0,
      results: [
        {
          recordKey: 'BAANKNET:BN123',
          status: 'VALID' as const,
          errors: []
        }
      ]
    }
    const hash = 'batch-hash'
    expect(parseStoredResponse(batchResponseDataSchema, batchResponse)).toEqual(
      batchResponse
    )
    expect(
      completedReplay(
        batchResponseDataSchema,
        { requestHash: hash, responseBody: batchResponse },
        hash
      )
    ).toEqual(batchResponse)
  })

  it('parses and replays stored crawl-run close responses', () => {
    const closeResponse = {
      crawlRunId: '00000000-0000-4000-8000-000000000001',
      clientRunId: 'client-run-1',
      contractVersion: '1.0',
      mode: 'TARGETED' as const,
      status: 'COMPLETED' as const,
      isComplete: false,
      lastAcceptedSequence: 1,
      receivedCount: 1,
      validCount: 1,
      invalidCount: 0,
      startedAt: '2026-08-15T08:30:00.000Z',
      endedAt: '2026-08-15T09:30:00.000Z',
      lastBatchAt: '2026-08-15T08:31:00.000Z',
      failureCode: null,
      failureSummary: null,
      limits: {
        maxBatchRecords: 100,
        maxBodyBytes: 1_048_576
      }
    }
    const hash = 'close-hash'
    expect(
      parseStoredResponse(crawlRunCloseResponseDataSchema, closeResponse)
    ).toEqual(closeResponse)
    expect(
      completedReplay(
        crawlRunCloseResponseDataSchema,
        { requestHash: hash, responseBody: closeResponse },
        hash
      )
    ).toEqual(closeResponse)
  })
})
