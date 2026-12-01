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
import type { CrawlRunStatusOut } from '../../src/interfaces/crawlRun.interface'
import { lockCrawlRunMutation } from '../../src/modules/ingestion/crawlRunLifecycle'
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

const completePartialFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/complete.partial-inventory.json'
    ),
    'utf8'
  )
)

const completeInventoryFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/complete.inventory-complete.json'
    ),
    'utf8'
  )
)

const failFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/fail.source-retry-exhausted.json'
    ),
    'utf8'
  )
)

function runStartPayload(clientRunId = randomUUID()) {
  return {
    ...runStartFixture,
    clientRunId
  }
}

function runStatusData(body: { data: unknown }): CrawlRunStatusOut {
  return body.data as CrawlRunStatusOut
}

function completePayload(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: '1.0',
    endedAt: '2026-08-15T09:30:00Z',
    lastSequence: 0,
    discoveredCount: 0,
    submittedRecordCount: 0,
    locallyRejectedCount: 0,
    isComplete: false,
    ...overrides
  }
}

function failPayload(overrides: Record<string, unknown> = {}) {
  return {
    ...failFixture,
    lastAttemptedSequence: 0,
    lastAcknowledgedSequence: 0,
    ...overrides
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function expectPending(
  promise: Promise<unknown>,
  ms: number
): Promise<void> {
  const winner = await Promise.race([
    promise.then((value) => ({ settled: true as const, value })),
    sleep(ms).then(() => ({ settled: false as const }))
  ])
  if (winner.settled) {
    throw new Error('request finished while crawl-run row lock was held')
  }
}

/**
 * Waits until `count` sessions in this run's database are blocked on a lock.
 * "Still pending after N ms" is not enough under load: a request may still be doing
 * its pre-lock reads, and a later request could then reach the lock queue first.
 */
/**
 * Waits until `count` sessions are queued behind `holderPid` (directly or behind
 * another waiter). Scoped to the holder because other test files share the database.
 */
async function waitForLockWaiters(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  holderPid: number,
  count: number
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const [row] = await app.prisma.$queryRaw<Array<{ waiting: bigint }>>`
      WITH RECURSIVE blocked AS (
        SELECT pid FROM pg_stat_activity
        WHERE ${holderPid}::int = ANY(pg_blocking_pids(pid))
        UNION
        SELECT a.pid FROM pg_stat_activity a
        JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
      )
      SELECT count(*) AS waiting FROM blocked`
    if (Number(row?.waiting ?? 0) >= count) {
      return
    }
    await sleep(25)
  }
  throw new Error(`expected ${count} sessions waiting on the crawl-run lock`)
}

async function startCrawlRun(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper,
  clientRunId = randomUUID(),
  payloadOverrides: Record<string, unknown> = {}
) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/ingestion/runs',
    headers: {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': randomUUID()
    },
    payload: {
      ...runStartPayload(clientRunId),
      ...payloadOverrides
    }
  })
  const body = expectSuccessEnvelope(response, 201)
  return body.data as { crawlRunId: string }
}

async function startRunAndSubmitBatch(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper
) {
  const { crawlRunId } = await startCrawlRun(app, scraper)
  const batchResponse = await app.inject({
    method: 'POST',
    url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
    headers: {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': randomUUID()
    },
    payload: {
      ...batchSingleFixture,
      batchId: `close-batch-${randomUUID().slice(0, 8)}`
    }
  })
  expectSuccessEnvelope(batchResponse, 201)
  return { crawlRunId }
}

describe('ingestion crawl run close', () => {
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

  it('completes an open run with no batches', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const idempotencyKey = randomUUID()

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': idempotencyKey
      },
      payload: completePayload()
    })

    const body = expectSuccessEnvelope(response, 200)
    const data = runStatusData(body)
    expect(data).toMatchObject({
      crawlRunId,
      status: 'COMPLETED',
      isComplete: false,
      lastAcceptedSequence: 0,
      receivedCount: 0,
      validCount: 0,
      invalidCount: 0
    })
    expect(data.endedAt).toBeTruthy()

    const run = await app.prisma.crawlRun.findUniqueOrThrow({
      where: { id: crawlRunId }
    })
    expect(run.status).toBe('COMPLETED')
    expect(run.isComplete).toBe(false)
  })

  it('completes after a batch with reconciled counters', async () => {
    const { crawlRunId } = await startRunAndSubmitBatch(app, scraper)
    const idempotencyKey = randomUUID()

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': idempotencyKey
      },
      payload: completePayload({
        lastSequence: 1,
        submittedRecordCount: 1,
        discoveredCount: 1
      })
    })

    const data = runStatusData(expectSuccessEnvelope(response, 200))
    expect(data).toMatchObject({
      status: 'COMPLETED',
      lastAcceptedSequence: 1,
      receivedCount: 1,
      validCount: 1,
      invalidCount: 0
    })
  })

  it('replays an identical complete with 200 and one terminal state', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const idempotencyKey = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }
    const payload = completePayload()

    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers,
      payload
    })
    const firstBody = expectSuccessEnvelope(first, 200)

    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers,
      payload
    })
    const replayBody = expectSuccessEnvelope(replay, 200)
    expect(replayBody.data).toEqual(firstBody.data)

    const completedCount = await app.prisma.crawlRun.count({
      where: { id: crawlRunId, status: 'COMPLETED' }
    })
    expect(completedCount).toBe(1)
  })

  it('fails an open run and retains batches', async () => {
    const { crawlRunId } = await startRunAndSubmitBatch(app, scraper)
    const idempotencyKey = randomUUID()

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': idempotencyKey
      },
      payload: failPayload({
        lastAttemptedSequence: 1,
        lastAcknowledgedSequence: 1
      })
    })

    const data = runStatusData(expectSuccessEnvelope(response, 200))
    expect(data).toMatchObject({
      status: 'FAILED',
      failureCode: 'SOURCE_RETRY_EXHAUSTED',
      failureSummary: 'Safe summary without secrets',
      lastAcceptedSequence: 1,
      receivedCount: 1
    })

    const batchCount = await app.prisma.ingestionBatch.count({
      where: { crawlRunId }
    })
    expect(batchCount).toBe(1)
  })

  it('replays an identical fail with 200', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const idempotencyKey = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }
    const payload = failPayload()

    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      headers,
      payload
    })
    const firstBody = expectSuccessEnvelope(first, 200)

    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      headers,
      payload
    })
    expect(expectSuccessEnvelope(replay, 200).data).toEqual(firstBody.data)
  })

  it('returns 409 RUN_COUNT_MISMATCH for wrong lastSequence or submittedRecordCount', async () => {
    const { crawlRunId } = await startRunAndSubmitBatch(app, scraper)

    const sequenceConflict = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: completePayload({
        lastSequence: 2,
        submittedRecordCount: 1
      })
    })
    expectErrorEnvelope(sequenceConflict, 409, 'RUN_COUNT_MISMATCH')

    const countConflict = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: completePayload({
        lastSequence: 1,
        submittedRecordCount: 2
      })
    })
    expectErrorEnvelope(countConflict, 409, 'RUN_COUNT_MISMATCH')
  })

  it('returns 409 RUN_COUNT_MISMATCH for wrong lastAcknowledgedSequence on fail', async () => {
    const { crawlRunId } = await startRunAndSubmitBatch(app, scraper)

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: failPayload({
        lastAttemptedSequence: 2,
        lastAcknowledgedSequence: 2
      })
    })
    expectErrorEnvelope(response, 409, 'RUN_COUNT_MISMATCH')
  })

  it('requires Idempotency-Key on complete and fail', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)

    const completeResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
      },
      payload: completePayload()
    })
    expectErrorEnvelope(completeResponse, 400, 'MISSING_IDEMPOTENCY_KEY')

    const failRun = await startCrawlRun(app, scraper)
    const failResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${failRun.crawlRunId}/fail`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
      },
      payload: failPayload()
    })
    expectErrorEnvelope(failResponse, 400, 'MISSING_IDEMPOTENCY_KEY')
  })

  it('returns 409 RUN_STATE_CONFLICT when completing after fail', async () => {
    const failedRun = await startCrawlRun(app, scraper)
    await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${failedRun.crawlRunId}/fail`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: failPayload()
    })

    const completeAfterFail = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${failedRun.crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: completePayload()
    })
    expectErrorEnvelope(completeAfterFail, 409, 'RUN_STATE_CONFLICT')
  })

  it('completes a TARGETED run with isComplete true', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper, randomUUID(), {
      scope: { city: 'Bengaluru', bank: 'Union Bank', pageLimit: 10 }
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...completeInventoryFixture,
        lastSequence: 0,
        submittedRecordCount: 0,
        discoveredCount: 0,
        locallyRejectedCount: 0,
        isComplete: true
      }
    })

    const data = runStatusData(expectSuccessEnvelope(response, 200))
    expect(data.isComplete).toBe(true)
    expect(data.mode).toBe('TARGETED')
  })

  it('returns 409 RUN_STATE_CONFLICT when isComplete is true and scope has a pageLimit', async () => {
    const cappedRun = await startCrawlRun(app, scraper, randomUUID(), {
      mode: 'DEVELOPMENT',
      scope: { city: 'Bengaluru', bank: 'Union Bank', pageLimit: 2 }
    })
    const isCompleteConflict = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${cappedRun.crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...completePartialFixture,
        lastSequence: 0,
        submittedRecordCount: 0,
        isComplete: true
      }
    })
    expectErrorEnvelope(isCompleteConflict, 409, 'RUN_STATE_CONFLICT')
  })

  it('returns 409 RUN_STATE_CONFLICT when failing after complete', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: completePayload()
    })

    const failAfterComplete = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: failPayload()
    })
    expectErrorEnvelope(failAfterComplete, 409, 'RUN_STATE_CONFLICT')
  })

  it('returns 409 RUN_COVERAGE_MISMATCH when isComplete counts do not reconcile', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper, randomUUID(), {
      mode: 'INVENTORY',
      scope: { city: 'Bengaluru', bank: 'Union Bank' }
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...completeInventoryFixture,
        lastSequence: 0,
        submittedRecordCount: 0,
        discoveredCount: 5,
        locallyRejectedCount: 0,
        isComplete: true
      }
    })

    expectErrorEnvelope(response, 409, 'RUN_COVERAGE_MISMATCH')
  })

  it('completes an INVENTORY run with isComplete true when scope has no pageLimit', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper, randomUUID(), {
      mode: 'INVENTORY',
      scope: { city: 'Bengaluru', bank: 'Union Bank' }
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...completeInventoryFixture,
        lastSequence: 0,
        submittedRecordCount: 0,
        discoveredCount: 0,
        locallyRejectedCount: 0
      }
    })

    const data = runStatusData(expectSuccessEnvelope(response, 200))
    expect(data).toMatchObject({
      mode: 'INVENTORY',
      status: 'COMPLETED',
      isComplete: true,
      lastAcceptedSequence: 0,
      receivedCount: 0
    })

    const run = await app.prisma.crawlRun.findUniqueOrThrow({
      where: { id: crawlRunId }
    })
    expect(run.isComplete).toBe(true)
    expect(run.runMode).toBe('INVENTORY')
  })

  it('returns 409 IDEMPOTENCY_KEY_REUSED when idempotency key is reused with changed body', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const idempotencyKey = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }

    await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers,
      payload: completePayload()
    })

    const conflict = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers,
      payload: completePayload({ discoveredCount: 99 })
    })
    expectErrorEnvelope(conflict, 409, 'IDEMPOTENCY_KEY_REUSED')
  })

  it('returns 409 RUN_CLOSED when submitting a batch after complete', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: completePayload()
    })

    const batchAfterClose = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...batchSingleFixture,
        batchId: `after-close-${randomUUID().slice(0, 8)}`
      }
    })
    expectErrorEnvelope(batchAfterClose, 409, 'RUN_CLOSED')
  })

  it('handles concurrent batch and complete without corrupt counters', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchId = `race-${randomUUID().slice(0, 8)}`
    const batchPayload = {
      ...batchSingleFixture,
      batchId
    }
    const completeBody = completePayload({
      lastSequence: 1,
      submittedRecordCount: 1,
      discoveredCount: 1
    })

    let releaseLock!: () => void
    let lockAcquired!: (pid: number) => void
    const release = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    const acquired = new Promise<number>((resolve) => {
      lockAcquired = resolve
    })
    const holder = app.prisma.$transaction(
      async (tx) => {
        await lockCrawlRunMutation(tx, crawlRunId)
        const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`
          SELECT pg_backend_pid() AS pid`
        lockAcquired(pid)
        await release
      },
      { timeout: 20_000 }
    )
    const holderPid = await acquired

    const batchRequest = app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: batchPayload
    })
    await expectPending(batchRequest, 300)
    await waitForLockWaiters(app, holderPid, 1)
    const completeRequest = app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: completeBody
    })
    await expectPending(completeRequest, 300)
    await waitForLockWaiters(app, holderPid, 2)
    releaseLock()
    await holder
    const [batchResponse, completeResponse] = await Promise.all([
      batchRequest,
      completeRequest
    ])

    expect(batchResponse.statusCode, batchResponse.body).toBe(201)
    expect(completeResponse.statusCode, completeResponse.body).toBe(200)

    const run = await app.prisma.crawlRun.findUniqueOrThrow({
      where: { id: crawlRunId }
    })

    expect(run.status).toBe('COMPLETED')
    expect(run.receivedCount).toBe(1)
    expect(run.lastSequence).toBe(1)
  })

  it('persists isComplete false from partial inventory fixture', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...completePartialFixture,
        lastSequence: 0,
        submittedRecordCount: 0
      }
    })

    const data = runStatusData(expectSuccessEnvelope(response, 200))
    expect(data.isComplete).toBe(false)

    const run = await app.prisma.crawlRun.findUniqueOrThrow({
      where: { id: crawlRunId }
    })
    expect(run.isComplete).toBe(false)
  })

  it('returns 404 for foreign run and 401 without auth', async () => {
    const foreign = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs/11111111-1111-4111-8111-111111111111/complete',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: completePayload()
    })
    expectErrorEnvelope(foreign, 404, 'RUN_NOT_FOUND')

    const unauthenticated = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${randomUUID()}/fail`,
      headers: {
        'content-type': 'application/json',
        'idempotency-key': randomUUID()
      },
      payload: failPayload()
    })
    expectErrorEnvelope(unauthenticated, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('does not leak bearer secrets in fail responses or logs', async () => {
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
      url: `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(
          localScraper.credential.keyId,
          localScraper.credential.secret
        ),
        'idempotency-key': randomUUID()
      },
      payload: failPayload()
    })
    expectSuccessEnvelope(response, 200)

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
