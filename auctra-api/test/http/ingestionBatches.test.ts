import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { createCapturingLogger } from '../helpers/captureLogger'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import { getAdminUserId } from '../helpers/testDatabase'
import { scraperBearerToken } from '../../src/lib/scraperCredential'
import { V1_LIMITS } from '../../src/modules/ingestion/contracts/v1/limits'
import type { BatchResponseData } from '../../src/modules/ingestion/contracts/v1/batch'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'

const runStartFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/run-start.valid-targeted.json'
    ),
    'utf8'
  )
)

const batchSingleFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.valid-single-record.json'
    ),
    'utf8'
  )
)

const batchMixedFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.valid-mixed-records.json'
    ),
    'utf8'
  )
)

const batchAllInvalidFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.all-invalid-records.json'
    ),
    'utf8'
  )
)

const batchReplayFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.replay-exact.json'
    ),
    'utf8'
  )
)

const batchDuplicateFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.duplicate-record-key.json'
    ),
    'utf8'
  )
)

const unsafeErrorPattern = /stack|ZodError|received (undefined|null)/i

function batchResponseData(body: { data: unknown }): BatchResponseData {
  return body.data as BatchResponseData
}

function expectSafeRecordErrors(results: BatchResponseData['results']) {
  for (const result of results) {
    for (const error of result.errors ?? []) {
      expect(Object.keys(error).sort()).toEqual(['code', 'message', 'path'])
      expect(error.message).not.toMatch(unsafeErrorPattern)
    }
  }
}

function isPostObservationValidStatus(status: string) {
  return status === 'DRAFT' || status === 'APPROVED'
}

async function expectBatchCountersMatchDb(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  crawlRunId: string,
  batchId: string,
  expected: {
    recordCount: number
    validCount: number
    invalidCount: number
  }
) {
  const batch = await app.prisma.ingestionBatch.findUniqueOrThrow({
    where: {
      crawlRunId_batchId: {
        crawlRunId,
        batchId
      }
    },
    include: {
      candidates: {
        include: { validationErrors: true }
      }
    }
  })

  expect(batch.recordCount).toBe(expected.recordCount)
  expect(batch.validCount).toBe(expected.validCount)
  expect(batch.invalidCount).toBe(expected.invalidCount)
  expect(batch.validCount + batch.invalidCount).toBe(batch.recordCount)
  expect(batch.candidates).toHaveLength(expected.recordCount)
  expect(
    batch.candidates.filter((candidate) =>
      isPostObservationValidStatus(candidate.status)
    )
  ).toHaveLength(expected.validCount)
  expect(
    batch.candidates.filter((candidate) => candidate.status === 'INVALID')
  ).toHaveLength(expected.invalidCount)

  const run = await app.prisma.crawlRun.findUniqueOrThrow({
    where: { id: crawlRunId }
  })
  expect(run.receivedCount).toBe(expected.recordCount)
  expect(run.validCount).toBe(expected.validCount)
  expect(run.invalidCount).toBe(expected.invalidCount)

  return batch
}

function runStartPayload(clientRunId = randomUUID()) {
  return {
    ...runStartFixture,
    clientRunId
  }
}

async function startCrawlRun(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper,
  clientRunId = randomUUID()
) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/ingestion/runs',
    headers: {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': randomUUID()
    },
    payload: runStartPayload(clientRunId)
  })
  const body = expectSuccessEnvelope(response, 201)
  return body.data as { crawlRunId: string }
}

describe('ingestion batch acceptance', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string
  let baanknetId!: string
  let scraper!: RegisteredScraper

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)
  })

  afterAll(async () => {
    await app.close()
  })

  it('accepts a valid single-record batch with 201 and persists candidates', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const idempotencyKey = randomUUID()

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': idempotencyKey
      },
      payload: batchSingleFixture
    })

    const body = expectSuccessEnvelope(response, 201)
    const data = batchResponseData(body)
    expect(data).toMatchObject({
      crawlRunId,
      batchId: batchSingleFixture.batchId,
      sequence: 1,
      status: 'ACCEPTED',
      recordCount: 1,
      validCount: 1,
      invalidCount: 0
    })
    expect(data.results[0]).toMatchObject({
      recordKey: 'BAANKNET:BN123',
      status: 'VALID',
      errors: []
    })

    const batchCount = await app.prisma.ingestionBatch.count({
      where: { crawlRunId, batchId: batchSingleFixture.batchId }
    })
    expect(batchCount).toBe(1)

    const run = await app.prisma.crawlRun.findUniqueOrThrow({
      where: { id: crawlRunId }
    })
    expect(run.status).toBe('RECEIVING')
    expect(run.lastSequence).toBe(1)
    expect(run.receivedCount).toBe(1)
    expect(run.validCount).toBe(1)
    expect(run.invalidCount).toBe(0)

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: {
        batch: { crawlRunId, batchId: batchSingleFixture.batchId }
      }
    })
    expect(candidate.observationResolution).not.toBeNull()
    const normalized = candidate.normalizedData as {
      identity?: unknown
      hashes?: unknown
      property?: unknown
      auction?: unknown
      documents?: unknown[]
      sourcePropertyId?: string | null
    }
    expect(normalized).toMatchObject({
      identity: batchSingleFixture.records[0].identity,
      hashes: batchSingleFixture.records[0].hashes,
      property: batchSingleFixture.records[0].property,
      auction: batchSingleFixture.records[0].auction,
      documents: batchSingleFixture.records[0].documents,
      sourcePropertyId: batchSingleFixture.records[0].sourcePropertyId
    })
  })

  it('accepts a sparse record as valid and leaves it pending review', async () => {
    const sparseRecord = JSON.parse(
      readFileSync(
        path.join(
          process.cwd(),
          'contracts/ingestion/v1/fixtures/record.valid-sparse-fields.json'
        ),
        'utf8'
      )
    ) as Record<string, unknown>
    const sourceRecordId = `SPARSE-${randomUUID().slice(0, 8)}`
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchId = `sparse-${randomUUID().slice(0, 8)}`

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        contractVersion: '1.0',
        batchId,
        sequence: 1,
        records: [
          {
            ...sparseRecord,
            recordKey: `BAANKNET:${sourceRecordId}`,
            sourceRecordId,
            sourceUrl: `https://example.invalid/listing/${sourceRecordId}`
          }
        ]
      }
    })

    const body = expectSuccessEnvelope(response, 201)
    const data = batchResponseData(body)
    expect(data).toMatchObject({
      recordCount: 1,
      validCount: 1,
      invalidCount: 0
    })
    expect(data.results[0]).toMatchObject({
      recordKey: `BAANKNET:${sourceRecordId}`,
      status: 'VALID',
      errors: []
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId },
      include: { validationErrors: true }
    })
    expect(candidate.status).toBe('DRAFT')
    expect(candidate.validationErrors).toHaveLength(0)
  })

  it('replays an identical batch with 200 without duplicate rows or counters', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const idempotencyKey = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }
    const payload = {
      ...batchReplayFixture,
      batchId: `replay-${randomUUID().slice(0, 8)}`
    }

    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers,
      payload
    })
    const firstBody = expectSuccessEnvelope(first, 201)

    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers,
      payload
    })
    const replayBody = expectSuccessEnvelope(replay, 200)
    expect(replayBody.data).toEqual(firstBody.data)

    const batchCount = await app.prisma.ingestionBatch.count({
      where: { crawlRunId, batchId: payload.batchId }
    })
    expect(batchCount).toBe(1)

    const run = await app.prisma.crawlRun.findUniqueOrThrow({
      where: { id: crawlRunId }
    })
    expect(run.lastSequence).toBe(1)
    expect(run.receivedCount).toBe(1)
  })

  it('replays observations for VALID candidates left unobserved', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const idempotencyKey = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }
    const payload = {
      ...batchReplayFixture,
      batchId: `unobserved-${randomUUID().slice(0, 8)}`
    }

    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers,
      payload
    })
    expectSuccessEnvelope(first, 201)

    const reset = await app.prisma.ingestionCandidate.updateMany({
      where: { batch: { crawlRunId, batchId: payload.batchId } },
      data: {
        status: 'VALID',
        observationResolution: null,
        reviewCaseId: null,
        queueDisposition: 'QUEUE'
      }
    })
    expect(reset.count).toBeGreaterThan(0)

    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers,
      payload
    })
    expectSuccessEnvelope(replay, 200)

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { batch: { crawlRunId, batchId: payload.batchId } }
    })
    expect(candidate.status).not.toBe('VALID')
    expect(candidate.observationResolution).not.toBeNull()
  })

  it('retries an observation once when a parallel intake wins the race', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const payload = {
      ...batchReplayFixture,
      batchId: `raced-${randomUUID().slice(0, 8)}`
    }
    const realTransaction = app.prisma.$transaction.bind(app.prisma)
    let calls = 0
    Object.defineProperty(app.prisma, '$transaction', {
      configurable: true,
      value: (...args: Parameters<typeof realTransaction>) => {
        calls += 1
        // Call 1 stores the batch; call 2 is the first observation attempt.
        if (calls === 2) {
          return Promise.reject(
            Object.assign(new Error('Unique constraint failed'), {
              code: 'P2002'
            })
          )
        }
        return realTransaction(...args)
      }
    })

    try {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        headers: {
          'content-type': 'application/json',
          ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
          'idempotency-key': randomUUID()
        },
        payload
      })
      expectSuccessEnvelope(response, 201)
    } finally {
      delete (app.prisma as { $transaction?: unknown }).$transaction
    }

    expect(calls).toBeGreaterThanOrEqual(3)
    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { batch: { crawlRunId, batchId: payload.batchId } }
    })
    expect(candidate.observationResolution).not.toBeNull()
  })

  it('accepts mixed valid and invalid records with per-record outcomes', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const sourceRecordId = `BN-MIX-${randomUUID().slice(0, 8)}`
    const payload = {
      ...batchMixedFixture,
      batchId: `mixed-${randomUUID().slice(0, 8)}`,
      records: batchMixedFixture.records.map(
        (record: Record<string, unknown>, index: number) =>
          index === 0
            ? {
                ...record,
                recordKey: `BAANKNET:${sourceRecordId}`,
                sourceRecordId
              }
            : record
      )
    }

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload
    })

    const body = expectSuccessEnvelope(response, 201)
    const data = batchResponseData(body)
    expect(data).toMatchObject({
      recordCount: 2,
      validCount: 1,
      invalidCount: 1
    })
    expect(data.results[1]?.status).toBe('INVALID')
    expect(data.results[1]?.errors[0]?.path).toBe('property.propertyType')
    expect(data.results[1]?.errors[0]?.code).toBe('INVALID_ENUM_VALUE')
    expectSafeRecordErrors(data.results)

    const batch = await expectBatchCountersMatchDb(
      app,
      crawlRunId,
      payload.batchId,
      {
        recordCount: 2,
        validCount: 1,
        invalidCount: 1
      }
    )

    const validCandidate = batch.candidates.find((candidate) =>
      isPostObservationValidStatus(candidate.status)
    )
    const invalidCandidate = batch.candidates.find(
      (candidate) => candidate.status === 'INVALID'
    )
    expect(validCandidate?.recordKey).toBe(`BAANKNET:${sourceRecordId}`)
    expect(validCandidate?.validationErrors).toHaveLength(0)
    expect(invalidCandidate?.recordKey).toBe('BAANKNET:BN124')
    expect(invalidCandidate?.validationErrors.length).toBeGreaterThan(0)
    expect(invalidCandidate?.validationErrors[0]?.code).toBe(
      'INVALID_ENUM_VALUE'
    )
  })

  it('replays a mixed batch with identical per-record outcomes', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const idempotencyKey = randomUUID()
    const payload = {
      ...batchMixedFixture,
      batchId: `mixed-replay-${randomUUID().slice(0, 8)}`
    }
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }

    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers,
      payload
    })
    const firstBody = expectSuccessEnvelope(first, 201)
    const firstData = batchResponseData(firstBody)

    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers,
      payload
    })
    const replayBody = expectSuccessEnvelope(replay, 200)
    expect(batchResponseData(replayBody).results).toEqual(firstData.results)

    const batchCount = await app.prisma.ingestionBatch.count({
      where: { crawlRunId, batchId: payload.batchId }
    })
    expect(batchCount).toBe(1)
  })

  it('accepts an all-invalid batch when the envelope is valid and quarantines every record', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const payload = {
      ...batchAllInvalidFixture,
      batchId: `all-invalid-${randomUUID().slice(0, 8)}`
    }

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload
    })

    const body = expectSuccessEnvelope(response, 201)
    const data = batchResponseData(body)
    expect(data).toMatchObject({
      status: 'ACCEPTED',
      recordCount: 2,
      validCount: 0,
      invalidCount: 2
    })
    expect(data.results.every((result) => result.status === 'INVALID')).toBe(
      true
    )
    expectSafeRecordErrors(data.results)

    const batch = await expectBatchCountersMatchDb(
      app,
      crawlRunId,
      payload.batchId,
      {
        recordCount: 2,
        validCount: 0,
        invalidCount: 2
      }
    )
    expect(
      batch.candidates.every(
        (candidate) => candidate.validationErrors.length > 0
      )
    ).toBe(true)

    const run = await app.prisma.crawlRun.findUniqueOrThrow({
      where: { id: crawlRunId }
    })
    expect(run.status).toBe('RECEIVING')
  })

  it('rejects duplicate recordKey within a batch without partial persistence', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...batchDuplicateFixture,
        batchId: `dup-key-${randomUUID().slice(0, 8)}`
      }
    })

    expectErrorEnvelope(response, 400, 'DUPLICATE_RECORD_KEY')

    const batchCount = await app.prisma.ingestionBatch.count({
      where: { crawlRunId }
    })
    expect(batchCount).toBe(0)
  })

  it('returns 409 when idempotency key is reused with changed content', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const idempotencyKey = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }

    await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers,
      payload: {
        ...batchSingleFixture,
        batchId: `idem-a-${randomUUID().slice(0, 8)}`
      }
    })

    const conflict = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers,
      payload: {
        ...batchSingleFixture,
        batchId: `idem-b-${randomUUID().slice(0, 8)}`
      }
    })
    expectErrorEnvelope(conflict, 409, 'IDEMPOTENCY_KEY_REUSED')
  })

  it('returns 409 when batchId is reused with different content', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchId = `reuse-${randomUUID().slice(0, 8)}`

    await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...batchSingleFixture,
        batchId
      }
    })

    const conflict = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...batchMixedFixture,
        batchId,
        sequence: 2
      }
    })
    expectErrorEnvelope(conflict, 409, 'BATCH_ID_REUSED')
  })

  it('returns 409 on sequence conflict for a new batch', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)

    const conflict = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...batchSingleFixture,
        batchId: `seq-skip-${randomUUID().slice(0, 8)}`,
        sequence: 2
      }
    })
    expectErrorEnvelope(conflict, 409, 'BATCH_SEQUENCE_CONFLICT')
  })

  it('requires Idempotency-Key on batch submit', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
      },
      payload: batchSingleFixture
    })
    expectErrorEnvelope(response, 400, 'MISSING_IDEMPOTENCY_KEY')
  })

  it('returns 401 without bearer credentials', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        'idempotency-key': randomUUID()
      },
      payload: batchSingleFixture
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('returns 404 for a foreign crawl run', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const other = await registerScraper(app, baanknetId)

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(other.credential.keyId, other.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: batchSingleFixture
    })
    expectErrorEnvelope(response, 404, 'RUN_NOT_FOUND')
  })

  it('returns 409 when the crawl run is closed', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await app.prisma.crawlRun.update({
      where: { id: crawlRunId },
      data: { status: 'COMPLETED' }
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: batchSingleFixture
    })
    expectErrorEnvelope(response, 409, 'RUN_CLOSED')
  })

  it('returns 413 for oversized request bodies', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const template = batchSingleFixture.records[0]
    const records = Array.from(
      { length: V1_LIMITS.maxBatchRecords + 1 },
      (_, i) => ({
        ...template,
        recordKey: `BAANKNET:BN${i}`,
        sourceRecordId: `BN${i}`
      })
    )

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        contractVersion: '1.0',
        batchId: 'oversized-batch',
        sequence: 1,
        records
      }
    })
    expectErrorEnvelope(response, 413, 'PAYLOAD_TOO_LARGE')
  })

  it('creates only one batch when concurrent submissions share the same identity', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchId = `concurrent-${randomUUID().slice(0, 8)}`
    const idempotencyKey = randomUUID()
    const payload = {
      ...batchReplayFixture,
      batchId
    }
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }

    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        app.inject({
          method: 'POST',
          url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
          headers,
          payload
        })
      )
    )

    const batchIds = new Set<string>()
    for (const response of responses) {
      expect([200, 201]).toContain(response.statusCode)
      const body = response.json() as {
        success: boolean
        data: { batchId: string }
      }
      expect(body.success).toBe(true)
      batchIds.add(body.data.batchId)
    }
    expect(batchIds.size).toBe(1)

    const batchCount = await app.prisma.ingestionBatch.count({
      where: { crawlRunId, batchId }
    })
    expect(batchCount).toBe(1)

    const run = await app.prisma.crawlRun.findUniqueOrThrow({
      where: { id: crawlRunId }
    })
    expect(run.receivedCount).toBe(1)
  })

  it('keeps accepted batch results immutable after candidate workflow mutation', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const idempotencyKey = randomUUID()
    const payload = {
      ...batchSingleFixture,
      batchId: `immutable-result-${randomUUID().slice(0, 8)}`,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:IMMUTABLE-${randomUUID().slice(0, 8)}`,
          sourceRecordId: `IMMUTABLE-${randomUUID().slice(0, 8)}`
        }
      ]
    }
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }

    const acceptedResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers,
      payload
    })
    const accepted = batchResponseData(
      expectSuccessEnvelope(acceptedResponse, 201)
    )

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { batch: { crawlRunId, batchId: payload.batchId } }
    })
    await app.prisma.ingestionCandidate.update({
      where: { id: candidate.id },
      data: {
        status: 'REJECTED',
        correctedData: { property: { title: 'Mutated after acceptance' } },
        version: { increment: 1 }
      }
    })

    const replayResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers,
      payload
    })
    const replayed = batchResponseData(
      expectSuccessEnvelope(replayResponse, 200)
    )

    expect(replayed).toEqual(accepted)
    expect(replayed.results[0]).toMatchObject({
      recordKey: payload.records[0].recordKey,
      status: 'VALID',
      errors: []
    })
  })

  it('does not leak secrets or authorization headers in responses or logs', async () => {
    const captured = createCapturingLogger()
    const localApp = await buildTestApp({ logger: captured.logger })
    const localAdminId = await getAdminUserId(localApp.prisma)
    const localScraper = await registerScraper(
      localApp,
      await getBaanknetSourceId(localApp.prisma)
    )
    const { crawlRunId } = await startCrawlRun(localApp, localScraper)

    captured.lines.length = 0
    const response = await localApp.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(
          localScraper.credential.keyId,
          localScraper.credential.secret
        ),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...batchSingleFixture,
        batchId: `secret-${randomUUID().slice(0, 8)}`
      }
    })
    expectSuccessEnvelope(response, 201)

    const responseText = JSON.stringify(response.json())
    expect(responseText).not.toContain(localScraper.credential.secret)
    expect(responseText).not.toMatch(/"authorization"\s*:/i)

    const logBlob = captured.lines.join('\n')
    expect(logBlob).not.toContain(localScraper.credential.secret)
    expect(logBlob).not.toContain(
      scraperBearerToken(
        localScraper.credential.keyId,
        localScraper.credential.secret
      )
    )

    await localApp.close()
  })
})
