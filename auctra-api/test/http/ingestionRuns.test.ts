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
import type { RunStartResponseData } from '../../src/modules/ingestion/contracts/v1/runStart'
import type { CrawlRunDetailOut } from '../../src/interfaces/ingestionQuery.interface'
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

function runStartPayload(clientRunId = randomUUID()) {
  return {
    ...runStartFixture,
    clientRunId
  }
}

describe('ingestion crawl runs', () => {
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

  it('starts a run with 201 and returns server limits', async () => {
    const clientRunId = randomUUID()
    const idempotencyKey = randomUUID()
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': idempotencyKey
      },
      payload: runStartPayload(clientRunId)
    })

    const body = expectSuccessEnvelope(response, 201)
    const data = body.data as RunStartResponseData
    expect(data).toMatchObject({
      clientRunId,
      contractVersion: '1.0',
      status: 'STARTED',
      lastAcceptedSequence: 0,
      limits: {
        maxBatchRecords: 100,
        maxBodyBytes: 1_048_576
      }
    })
    expect(data.crawlRunId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    )

    const count = await app.prisma.crawlRun.count({
      where: { scraperId: scraper.id, clientRunId }
    })
    expect(count).toBe(1)
  })

  it('replays an identical start with 200 and the same crawlRunId', async () => {
    const clientRunId = randomUUID()
    const idempotencyKey = randomUUID()
    const payload = runStartPayload(clientRunId)
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers,
      payload
    })
    const firstBody = expectSuccessEnvelope(first, 201)
    const firstData = firstBody.data as RunStartResponseData

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers,
      payload
    })
    const replayBody = expectSuccessEnvelope(replay, 200)
    const replayData = replayBody.data as RunStartResponseData
    expect(replayData.crawlRunId).toBe(firstData.crawlRunId)

    const count = await app.prisma.crawlRun.count({
      where: { scraperId: scraper.id, clientRunId }
    })
    expect(count).toBe(1)
  })

  it('returns 409 when idempotency key is reused with changed content', async () => {
    const idempotencyKey = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }

    await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers,
      payload: runStartPayload(randomUUID())
    })

    const conflict = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers,
      payload: runStartPayload(randomUUID())
    })
    expectErrorEnvelope(conflict, 409, 'IDEMPOTENCY_KEY_REUSED')
  })

  it('returns 409 when clientRunId is reused with different scope', async () => {
    const clientRunId = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    }

    await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: runStartPayload(clientRunId)
    })

    const conflict = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: {
        ...runStartPayload(clientRunId),
        scope: { ...runStartFixture.scope, pageLimit: 20 }
      }
    })
    expectErrorEnvelope(conflict, 409, 'RUN_ID_REUSED')
  })

  it('requires Idempotency-Key on POST /runs', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
      },
      payload: runStartPayload()
    })
    expectErrorEnvelope(response, 400, 'MISSING_IDEMPOTENCY_KEY')
  })

  it('returns 401 without bearer credentials', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': randomUUID()
      },
      payload: runStartPayload()
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('resumes an existing clientRunId with a new idempotency key', async () => {
    const clientRunId = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    }

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: runStartPayload(clientRunId)
    })
    const firstBody = expectSuccessEnvelope(first, 201)
    const firstData = firstBody.data as RunStartResponseData

    const resumed = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: runStartPayload(clientRunId)
    })
    const resumedBody = expectSuccessEnvelope(resumed, 200)
    const resumedData = resumedBody.data as RunStartResponseData
    expect(resumedData.crawlRunId).toBe(firstData.crawlRunId)

    const count = await app.prisma.crawlRun.count({
      where: { scraperId: scraper.id, clientRunId }
    })
    expect(count).toBe(1)
  })

  it('resumes with current lastAcceptedSequence when the run has progressed', async () => {
    const clientRunId = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    }

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: runStartPayload(clientRunId)
    })
    const { crawlRunId } = expectSuccessEnvelope(first, 201)
      .data as RunStartResponseData

    await app.prisma.crawlRun.update({
      where: { id: crawlRunId },
      data: { lastSequence: 3, status: 'RECEIVING', receivedCount: 3 }
    })

    const resumed = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: runStartPayload(clientRunId)
    })
    const resumedBody = expectSuccessEnvelope(resumed, 200)
    expect(resumedBody.data as RunStartResponseData).toMatchObject({
      crawlRunId,
      clientRunId,
      status: 'STARTED',
      lastAcceptedSequence: 3
    })
  })

  it('replays start idempotency with current lastAcceptedSequence after batches', async () => {
    const clientRunId = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': clientRunId
    }
    const payload = runStartPayload(clientRunId)

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers,
      payload
    })
    const { crawlRunId } = expectSuccessEnvelope(first, 201)
      .data as RunStartResponseData

    await app.prisma.crawlRun.update({
      where: { id: crawlRunId },
      data: { lastSequence: 4, status: 'RECEIVING', receivedCount: 4 }
    })

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers,
      payload
    })
    const replayBody = expectSuccessEnvelope(replay, 200)
    expect(replayBody.data as RunStartResponseData).toMatchObject({
      crawlRunId,
      clientRunId,
      status: 'STARTED',
      lastAcceptedSequence: 4
    })
  })

  it('creates only one run when concurrent starts share the same identity', async () => {
    const clientRunId = randomUUID()
    const idempotencyKey = randomUUID()
    const payload = runStartPayload(clientRunId)
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    }

    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        app.inject({
          method: 'POST',
          url: '/api/v1/ingestion/runs',
          headers,
          payload
        })
      )
    )

    // Losers may see 409 while the winner still holds the idempotency lock,
    // or right as that lock flips to COMPLETED. The hard guarantee is a single
    // crawl run, not that every caller gets 200/201.
    const crawlRunIds = new Set<string>()
    let successCount = 0
    for (const response of responses) {
      expect([200, 201, 409]).toContain(response.statusCode)
      if (response.statusCode === 409) {
        const body = response.json() as {
          success: false
          error: { code: string }
        }
        expect(body.success).toBe(false)
        expect([
          'CONCURRENT_WRITE_CONFLICT',
          'IDEMPOTENCY_ALREADY_COMPLETED',
          'IDEMPOTENCY_REQUEST_IN_PROGRESS'
        ]).toContain(body.error.code)
        continue
      }
      const body = expectSuccessEnvelope(
        response,
        response.statusCode as 200 | 201
      ).data as { crawlRunId: string }
      crawlRunIds.add(body.crawlRunId)
      successCount += 1
    }
    expect(successCount).toBeGreaterThan(0)
    expect(crawlRunIds.size).toBe(1)

    const count = await app.prisma.crawlRun.count({
      where: { scraperId: scraper.id, clientRunId }
    })
    expect(count).toBe(1)
  })

  it('does not leak secrets or authorization headers in responses or logs', async () => {
    const captured = createCapturingLogger()
    const localApp = await buildTestApp({ logger: captured.logger })
    const localAdminId = await getAdminUserId(localApp.prisma)
    const localScraper = await registerScraper(
      localApp,
      await getBaanknetSourceId(localApp.prisma)
    )

    captured.lines.length = 0
    const response = await localApp.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(
          localScraper.credential.keyId,
          localScraper.credential.secret
        ),
        'idempotency-key': randomUUID()
      },
      payload: runStartPayload()
    })
    expectSuccessEnvelope(response, 201)

    const responseText = JSON.stringify(response.json())
    expect(responseText).not.toContain(localScraper.credential.secret)
    expect(responseText).not.toMatch(/"authorization"\s*:/i)

    const failed = await localApp.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(
          localScraper.credential.keyId,
          'wrongsecretwrongsecretwrong'
        ),
        'idempotency-key': randomUUID()
      },
      payload: runStartPayload()
    })
    expectErrorEnvelope(failed, 401, 'AUTHENTICATION_REQUIRED')
    const errorText = JSON.stringify(failed.json())
    expect(errorText).not.toContain(localScraper.credential.secret)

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

  it('returns own run status and hides foreign runs as 404', async () => {
    const clientRunId = randomUUID()
    const started = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: runStartPayload(clientRunId)
    })
    const { crawlRunId } = expectSuccessEnvelope(started, 201)
      .data as RunStartResponseData

    const status = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}`,
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    const statusBody = expectSuccessEnvelope(status, 200)
    expect(statusBody.data as CrawlRunDetailOut).toMatchObject({
      crawlRunId,
      clientRunId,
      status: 'STARTED',
      lastAcceptedSequence: 0,
      receivedCount: 0,
      validCount: 0,
      invalidCount: 0,
      isComplete: false
    })

    const other = await registerScraper(app, baanknetId)
    const foreign = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}`,
      headers: bearerHeader(other.credential.keyId, other.credential.secret)
    })
    expectErrorEnvelope(foreign, 404, 'RUN_NOT_FOUND')
  })
})
