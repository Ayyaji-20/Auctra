import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { createCapturingLogger } from '../helpers/captureLogger'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import {
  assertRunCounts,
  assertTableCounts,
  batchResponseData,
  loadManifestFixture,
  postIngestion,
  snapshotReconciliation
} from '../helpers/jointIngestion'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import { loginAsAdminHeader } from '../helpers/authSession'
import { getAdminUserId } from '../helpers/testDatabase'
import { scraperBearerToken } from '../../src/lib/scraperCredential'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'

const unsafeErrorPattern = /stack|ZodError|received (undefined|null)/i

describe.sequential(
  'joint ingestion contract — complete path (runbook M3)',
  () => {
    let app!: Awaited<ReturnType<typeof buildTestApp>>
    let scraper!: RegisteredScraper
    let adminId!: string
    let baanknetId!: string

    let crawlRunId!: string
    let clientRunId!: string
    let runStartIdempotencyKey!: string
    let runStartPayload!: Record<string, unknown>
    let batchIdempotencyKey!: string
    let batchPayload!: Record<string, unknown>
    let firstBatchBody!: ReturnType<typeof expectSuccessEnvelope>
    let completeIdempotencyKey!: string
    let completePayload!: Record<string, unknown>

    beforeAll(async () => {
      app = await buildTestApp()
      adminId = await getAdminUserId(app.prisma)
      baanknetId = await getBaanknetSourceId(app.prisma)
      scraper = await registerScraper(app, baanknetId)

      clientRunId = randomUUID()
      runStartIdempotencyKey = randomUUID()
      runStartPayload = {
        ...loadManifestFixture('run-start.valid-targeted'),
        clientRunId
      }

      const batchFixture = loadManifestFixture<Record<string, unknown>>(
        'batch.valid-single-record'
      )
      batchIdempotencyKey = randomUUID()
      batchPayload = {
        ...batchFixture,
        batchId: `joint-${randomUUID().slice(0, 8)}`
      }

      completeIdempotencyKey = randomUUID()
      completePayload = {
        ...loadManifestFixture('complete.partial-inventory'),
        lastSequence: 3,
        submittedRecordCount: 4
      }
    })

    afterAll(async () => {
      await app.close()
    })

    const bearer = () =>
      bearerHeader(scraper.credential.keyId, scraper.credential.secret)

    it('step 1: starts a run from manifest fixture (201)', async () => {
      const response = await postIngestion(app, '/api/v1/ingestion/runs', {
        bearer: bearer(),
        idempotencyKey: runStartIdempotencyKey,
        payload: runStartPayload
      })
      const body = expectSuccessEnvelope(response, 201)
      crawlRunId = (body.data as { crawlRunId: string }).crawlRunId

      const runCount = await app.prisma.crawlRun.count({
        where: { scraperId: scraper.id, clientRunId }
      })
      expect(runCount).toBe(1)
    })

    it('step 2: replays identical start without duplicate run (200)', async () => {
      const response = await postIngestion(app, '/api/v1/ingestion/runs', {
        bearer: bearer(),
        idempotencyKey: runStartIdempotencyKey,
        payload: runStartPayload
      })
      const body = expectSuccessEnvelope(response, 200)
      expect((body.data as { crawlRunId: string }).crawlRunId).toBe(crawlRunId)

      const runCount = await app.prisma.crawlRun.count({
        where: { scraperId: scraper.id, clientRunId }
      })
      expect(runCount).toBe(1)
    })

    it('step 3: submits valid single-record batch (201)', async () => {
      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        {
          bearer: bearer(),
          idempotencyKey: batchIdempotencyKey,
          payload: batchPayload
        }
      )
      firstBatchBody = expectSuccessEnvelope(response, 201)
      const data = batchResponseData(firstBatchBody)
      expect(data).toMatchObject({
        recordCount: 1,
        validCount: 1,
        invalidCount: 0,
        sequence: 1
      })

      await assertRunCounts(app, crawlRunId, {
        lastSequence: 1,
        receivedCount: 1,
        validCount: 1,
        invalidCount: 0,
        status: 'RECEIVING'
      })
      await assertTableCounts(app, crawlRunId, {
        batches: 1,
        candidates: 1,
        batchId: batchPayload.batchId as string
      })
    })

    it('step 4: replays identical batch without duplicate rows (200)', async () => {
      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        {
          bearer: bearer(),
          idempotencyKey: batchIdempotencyKey,
          payload: batchPayload
        }
      )
      const replay = expectSuccessEnvelope(response, 200)
      expect(replay.data).toEqual(firstBatchBody.data)

      await assertTableCounts(app, crawlRunId, {
        batches: 1,
        candidates: 1,
        batchId: batchPayload.batchId as string
      })
      await assertRunCounts(app, crawlRunId, {
        lastSequence: 1,
        receivedCount: 1
      })
    })

    it('step 5: submits mixed valid/invalid batch (201)', async () => {
      const mixedFixture = loadManifestFixture<Record<string, unknown>>(
        'batch.valid-mixed-records'
      )
      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        {
          bearer: bearer(),
          idempotencyKey: randomUUID(),
          payload: {
            ...mixedFixture,
            batchId: `joint-mixed-${randomUUID().slice(0, 8)}`,
            sequence: 2
          }
        }
      )
      const body = expectSuccessEnvelope(response, 201)
      const data = batchResponseData(body)
      expect(data).toMatchObject({
        recordCount: 2,
        validCount: 1,
        invalidCount: 1
      })
      expect(data.results[0]?.status).toBe('VALID')
      expect(data.results[1]?.status).toBe('INVALID')
      expect(data.results[1]?.errors[0]?.code).toBe('INVALID_ENUM_VALUE')

      await assertRunCounts(app, crawlRunId, {
        lastSequence: 2,
        receivedCount: 3,
        validCount: 2,
        invalidCount: 1
      })
      await assertTableCounts(app, crawlRunId, { batches: 2, candidates: 3 })
    })

    it('step 6: rejects idempotency key reused with changed body (409)', async () => {
      const conflictKey = randomUUID()
      const headers = bearer()
      const idemBase = {
        ...loadManifestFixture('batch.valid-single-record'),
        sequence: 3
      }
      await postIngestion(app, `/api/v1/ingestion/runs/${crawlRunId}/batches`, {
        bearer: headers,
        idempotencyKey: conflictKey,
        payload: {
          ...idemBase,
          batchId: `idem-a-${randomUUID().slice(0, 8)}`
        }
      })

      const beforeBatches = await app.prisma.ingestionBatch.count({
        where: { crawlRunId }
      })
      const beforeCandidates = await app.prisma.ingestionCandidate.count({
        where: { batch: { crawlRunId } }
      })

      const conflict = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        {
          bearer: headers,
          idempotencyKey: conflictKey,
          payload: {
            ...idemBase,
            batchId: `idem-b-${randomUUID().slice(0, 8)}`
          }
        }
      )
      expectErrorEnvelope(conflict, 409, 'IDEMPOTENCY_KEY_REUSED')

      expect(
        await app.prisma.ingestionBatch.count({ where: { crawlRunId } })
      ).toBe(beforeBatches)
      expect(
        await app.prisma.ingestionCandidate.count({
          where: { batch: { crawlRunId } }
        })
      ).toBe(beforeCandidates)
    })

    it('step 7: lost-response retry replays batch with one committed outcome (200)', async () => {
      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        {
          bearer: bearer(),
          idempotencyKey: batchIdempotencyKey,
          payload: batchPayload
        }
      )
      const replay = expectSuccessEnvelope(response, 200)
      expect(replay.data).toEqual(firstBatchBody.data)
      await assertTableCounts(app, crawlRunId, { batches: 3, candidates: 4 })
    })

    it('step 8: completes run with aligned manifest counts (200)', async () => {
      await snapshotReconciliation(app, crawlRunId, bearer())

      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/complete`,
        {
          bearer: bearer(),
          idempotencyKey: completeIdempotencyKey,
          payload: completePayload
        }
      )
      const body = expectSuccessEnvelope(response, 200)
      expect(body.data).toMatchObject({
        status: 'COMPLETED',
        isComplete: false
      })
      await assertRunCounts(app, crawlRunId, { status: 'COMPLETED' })
    })

    it('step 9: replays complete without changing terminal state (200)', async () => {
      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/complete`,
        {
          bearer: bearer(),
          idempotencyKey: completeIdempotencyKey,
          payload: completePayload
        }
      )
      expectSuccessEnvelope(response, 200)
      await assertRunCounts(app, crawlRunId, { status: 'COMPLETED' })
    })

    it('step 10: rejects batch after run close (409 RUN_CLOSED)', async () => {
      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        {
          bearer: bearer(),
          idempotencyKey: randomUUID(),
          payload: {
            ...loadManifestFixture('batch.valid-single-record'),
            batchId: `after-close-${randomUUID().slice(0, 8)}`,
            sequence: 4
          }
        }
      )
      expectErrorEnvelope(response, 409, 'RUN_CLOSED')
    })
  }
)

describe.sequential(
  'joint ingestion contract — M4 interrupt/resume simulation',
  () => {
    let app!: Awaited<ReturnType<typeof buildTestApp>>
    let scraper!: RegisteredScraper
    let adminId!: string
    let baanknetId!: string

    let clientRunId!: string
    let crawlRunId!: string
    let runStartIdempotencyKey!: string
    let runStartPayload!: Record<string, unknown>
    let batchIdempotencyKey!: string
    let batchPayload!: Record<string, unknown>
    let firstBatchBody!: ReturnType<typeof expectSuccessEnvelope>
    let completeIdempotencyKey!: string

    beforeAll(async () => {
      app = await buildTestApp()
      adminId = await getAdminUserId(app.prisma)
      baanknetId = await getBaanknetSourceId(app.prisma)
      scraper = await registerScraper(app, baanknetId)

      clientRunId = randomUUID()
      runStartIdempotencyKey = randomUUID()
      runStartPayload = {
        ...loadManifestFixture('run-start.valid-targeted'),
        clientRunId
      }

      const batchFixture = loadManifestFixture<Record<string, unknown>>(
        'batch.valid-single-record'
      )
      batchIdempotencyKey = randomUUID()
      batchPayload = {
        ...batchFixture,
        batchId: `m4-interrupt-${randomUUID().slice(0, 8)}`
      }

      completeIdempotencyKey = randomUUID()
    })

    afterAll(async () => {
      await app.close()
    })

    const bearer = () =>
      bearerHeader(scraper.credential.keyId, scraper.credential.secret)

    it('step 1: starts a run from manifest fixture (201)', async () => {
      const response = await postIngestion(app, '/api/v1/ingestion/runs', {
        bearer: bearer(),
        idempotencyKey: runStartIdempotencyKey,
        payload: runStartPayload
      })
      const body = expectSuccessEnvelope(response, 201)
      crawlRunId = (body.data as { crawlRunId: string }).crawlRunId
    })

    it('step 2: submits first batch — interruption point (201)', async () => {
      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        {
          bearer: bearer(),
          idempotencyKey: batchIdempotencyKey,
          payload: batchPayload
        }
      )
      firstBatchBody = expectSuccessEnvelope(response, 201)
      await assertRunCounts(app, crawlRunId, {
        lastSequence: 1,
        receivedCount: 1,
        validCount: 1,
        invalidCount: 0
      })
      await assertTableCounts(app, crawlRunId, { batches: 1, candidates: 1 })
    })

    it('step 3: simulates scraper crash — no further batches submitted', async () => {
      const run = await app.prisma.crawlRun.findUniqueOrThrow({
        where: { id: crawlRunId }
      })
      expect(run.status).toBe('RECEIVING')
      expect(run.lastSequence).toBe(1)
    })

    it('step 4: resumes run with same clientRunId and new idempotency key (200)', async () => {
      const response = await postIngestion(app, '/api/v1/ingestion/runs', {
        bearer: bearer(),
        idempotencyKey: randomUUID(),
        payload: runStartPayload
      })
      const body = expectSuccessEnvelope(response, 200)
      expect((body.data as { crawlRunId: string }).crawlRunId).toBe(crawlRunId)
      expect(
        (body.data as { lastAcceptedSequence: number }).lastAcceptedSequence
      ).toBe(1)
    })

    it('step 5: replays batch 1 with same idempotency key — no duplicate rows (200)', async () => {
      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        {
          bearer: bearer(),
          idempotencyKey: batchIdempotencyKey,
          payload: batchPayload
        }
      )
      const replay = expectSuccessEnvelope(response, 200)
      expect(replay.data).toEqual(firstBatchBody.data)
      await assertTableCounts(app, crawlRunId, { batches: 1, candidates: 1 })
      await assertRunCounts(app, crawlRunId, {
        lastSequence: 1,
        receivedCount: 1
      })
    })

    it('step 6: submits batch 2 after resume (201)', async () => {
      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        {
          bearer: bearer(),
          idempotencyKey: randomUUID(),
          payload: {
            ...loadManifestFixture('batch.valid-single-record'),
            batchId: `m4-resume-${randomUUID().slice(0, 8)}`,
            sequence: 2
          }
        }
      )
      expectSuccessEnvelope(response, 201)
      await assertRunCounts(app, crawlRunId, {
        lastSequence: 2,
        receivedCount: 2,
        validCount: 2
      })
      await assertTableCounts(app, crawlRunId, { batches: 2, candidates: 2 })
    })

    it('step 7: completes run with aligned manifest counts (200)', async () => {
      await snapshotReconciliation(app, crawlRunId, bearer())

      const response = await postIngestion(
        app,
        `/api/v1/ingestion/runs/${crawlRunId}/complete`,
        {
          bearer: bearer(),
          idempotencyKey: completeIdempotencyKey,
          payload: {
            ...loadManifestFixture('complete.partial-inventory'),
            lastSequence: 2,
            submittedRecordCount: 2,
            isComplete: false
          }
        }
      )
      expectSuccessEnvelope(response, 200)
      await assertRunCounts(app, crawlRunId, { status: 'COMPLETED' })
    })

    it('step 8: reconciliation snapshot still passes after terminal close', async () => {
      const detail = await snapshotReconciliation(app, crawlRunId, bearer())
      expect(detail.receivedCount).toBe(2)
      expect(detail.validCount).toBe(2)
      expect(detail.isComplete).toBe(false)
    })
  }
)

describe.sequential('joint ingestion contract — fail path', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let scraper!: RegisteredScraper
  let adminId!: string
  let baanknetId!: string
  let crawlRunId!: string
  let failIdempotencyKey!: string
  let failPayload!: Record<string, unknown>

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)

    failIdempotencyKey = randomUUID()
    failPayload = {
      ...loadManifestFixture('fail.source-retry-exhausted'),
      lastAttemptedSequence: 0,
      lastAcknowledgedSequence: 0
    }
  })

  afterAll(async () => {
    await app.close()
  })

  const bearer = () =>
    bearerHeader(scraper.credential.keyId, scraper.credential.secret)

  it('starts a run for fail path (201)', async () => {
    const response = await postIngestion(app, '/api/v1/ingestion/runs', {
      bearer: bearer(),
      idempotencyKey: randomUUID(),
      payload: {
        ...loadManifestFixture('run-start.valid-targeted'),
        clientRunId: randomUUID()
      }
    })
    const body = expectSuccessEnvelope(response, 201)
    crawlRunId = (body.data as { crawlRunId: string }).crawlRunId
  })

  it('fails the run from manifest fixture (200 FAILED)', async () => {
    const response = await postIngestion(
      app,
      `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      {
        bearer: bearer(),
        idempotencyKey: failIdempotencyKey,
        payload: failPayload
      }
    )
    const body = expectSuccessEnvelope(response, 200)
    expect(body.data).toMatchObject({
      status: 'FAILED',
      failureCode: 'SOURCE_RETRY_EXHAUSTED'
    })
    await assertRunCounts(app, crawlRunId, { status: 'FAILED' })
  })

  it('replays identical fail without duplicate terminal writes (200)', async () => {
    const response = await postIngestion(
      app,
      `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      {
        bearer: bearer(),
        idempotencyKey: failIdempotencyKey,
        payload: failPayload
      }
    )
    expectSuccessEnvelope(response, 200)
    await assertRunCounts(app, crawlRunId, { status: 'FAILED' })
  })
})

describe('joint ingestion contract — invalid envelopes', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let scraper!: RegisteredScraper
  let adminId!: string
  let baanknetId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)
  })

  afterAll(async () => {
    await app.close()
  })

  const bearer = () =>
    bearerHeader(scraper.credential.keyId, scraper.credential.secret)

  it('rejects unsupported contract version at HTTP boundary', async () => {
    const response = await postIngestion(app, '/api/v1/ingestion/runs', {
      bearer: bearer(),
      idempotencyKey: randomUUID(),
      payload: loadManifestFixture('run-start.unsupported-version')
    })
    expectErrorEnvelope(response, 400, 'UNSUPPORTED_CONTRACT_VERSION')
  })

  it('rejects malformed envelope at HTTP boundary', async () => {
    const response = await postIngestion(app, '/api/v1/ingestion/runs', {
      bearer: bearer(),
      idempotencyKey: randomUUID(),
      payload: loadManifestFixture('run-start.malformed-envelope')
    })
    expectErrorEnvelope(response, 400, 'MALFORMED_ENVELOPE')
  })
})

describe('joint ingestion contract — auth denial subset', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let scraper!: RegisteredScraper
  let adminAuth!: Record<string, string>
  let baanknetId!: string
  let logLines!: string[]

  beforeAll(async () => {
    const captured = createCapturingLogger()
    logLines = captured.lines
    app = await buildTestApp({ logger: captured.logger })
    adminAuth = await loginAsAdminHeader(app)
    baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)
  })

  afterAll(async () => {
    await app.close()
  })

  it('returns 401 when authorization is missing', async () => {
    const response = await postIngestion(app, '/api/v1/ingestion/runs', {
      idempotencyKey: randomUUID(),
      payload: loadManifestFixture('run-start.valid-targeted')
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('returns 403 when scraper is disabled', async () => {
    const local = await registerScraper(app, baanknetId)
    const disabled = await postIngestion(
      app,
      `/api/v1/scrapers/${local.id}/disable`,
      {
        bearer: adminAuth,
        payload: { version: local.version }
      }
    )
    expectSuccessEnvelope(disabled, 200)

    const response = await postIngestion(app, '/api/v1/ingestion/runs', {
      bearer: bearerHeader(local.credential.keyId, local.credential.secret),
      idempotencyKey: randomUUID(),
      payload: loadManifestFixture('run-start.valid-targeted')
    })
    expectErrorEnvelope(response, 403, 'SCRAPER_DISABLED')
  })

  it('returns 404 for foreign run without existence leak', async () => {
    const foreignId = '11111111-1111-4111-8111-111111111111'
    const response = await postIngestion(
      app,
      `/api/v1/ingestion/runs/${foreignId}`,
      {
        bearer: bearerHeader(
          scraper.credential.keyId,
          scraper.credential.secret
        ),
        method: 'GET'
      }
    )
    expectErrorEnvelope(response, 404, 'RUN_NOT_FOUND')
  })

  it('does not leak bearer secrets in auth denial logs', async () => {
    const token = scraperBearerToken(
      scraper.credential.keyId,
      scraper.credential.secret
    )
    await postIngestion(app, '/api/v1/ingestion/me', {
      bearer: bearerHeader(
        scraper.credential.keyId,
        'wrongsecretwrongsecretwrongsecret'
      ),
      method: 'GET'
    })

    const responseText = JSON.stringify(logLines)
    expect(responseText).not.toContain(scraper.credential.secret)
    expect(responseText).not.toContain(token)
    expect(responseText).not.toMatch(unsafeErrorPattern)
  })
})
