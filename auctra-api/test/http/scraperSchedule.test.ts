import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectSuccessEnvelope } from '../helpers/envelope'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import { getAdminUserId } from '../helpers/testDatabase'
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

const completeInventoryFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/complete.inventory-complete.json'
    ),
    'utf8'
  )
)

async function startCrawlRun(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper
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
      ...runStartFixture,
      clientRunId: randomUUID(),
      mode: 'INVENTORY',
      scope: { city: 'Bengaluru', bank: 'Union Bank' }
    }
  })
  const body = expectSuccessEnvelope(response, 201)
  return (body.data as { crawlRunId: string }).crawlRunId
}

describe('scraper runtime schedule', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let baanknetId!: string
  let scraper!: RegisteredScraper

  beforeAll(async () => {
    app = await buildTestApp()
    await getAdminUserId(app.prisma)
    baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)
  })

  afterAll(async () => {
    await app.close()
  })

  it('advances nextRunAt when a crawl completes with isComplete true', async () => {
    await app.prisma.scraper.update({
      where: { id: scraper.id },
      data: { scheduleIntervalSeconds: 3600, nextRunAt: null }
    })

    const crawlRunId = await startCrawlRun(app, scraper)
    const endedAt = '2026-09-04T15:30:00.000Z'
    const completePayload = {
      ...completeInventoryFixture,
      endedAt,
      lastSequence: 0,
      submittedRecordCount: 0,
      discoveredCount: 0,
      locallyRejectedCount: 0,
      isComplete: true
    }

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: completePayload
    })
    expectSuccessEnvelope(response, 200)

    const updated = await app.prisma.scraper.findUniqueOrThrow({
      where: { id: scraper.id }
    })
    expect(updated.nextRunAt?.toISOString()).toBe('2026-09-04T16:30:00.000Z')
  })

  it('advances nextRunAt by the interval when a crawl completes partially', async () => {
    const local = await registerScraper(app, baanknetId)
    await app.prisma.scraper.update({
      where: { id: local.id },
      data: { scheduleIntervalSeconds: 86400, nextRunAt: null }
    })

    const crawlRunId = await startCrawlRun(app, local)
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(local.credential.keyId, local.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        contractVersion: '1.0',
        endedAt: '2026-09-04T15:30:00.000Z',
        lastSequence: 0,
        discoveredCount: 0,
        submittedRecordCount: 0,
        locallyRejectedCount: 0,
        isComplete: false
      }
    })
    expectSuccessEnvelope(response, 200)

    const updated = await app.prisma.scraper.findUniqueOrThrow({
      where: { id: local.id }
    })
    expect(updated.nextRunAt?.toISOString()).toBe('2026-09-05T15:30:00.000Z')
  })

  it('advances nextRunAt by the retry delay when a crawl fails', async () => {
    const local = await registerScraper(app, baanknetId)
    await app.prisma.scraper.update({
      where: { id: local.id },
      data: { scheduleIntervalSeconds: 86400, nextRunAt: null }
    })

    const crawlRunId = await startCrawlRun(app, local)
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(local.credential.keyId, local.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        contractVersion: '1.0',
        endedAt: '2026-09-04T15:30:00.000Z',
        lastAttemptedSequence: 0,
        lastAcknowledgedSequence: 0,
        error: {
          code: 'SOURCE_RETRY_EXHAUSTED',
          message: 'Source unavailable',
          retryable: true
        }
      }
    })
    expectSuccessEnvelope(response, 200)

    const updated = await app.prisma.scraper.findUniqueOrThrow({
      where: { id: local.id }
    })
    expect(updated.nextRunAt?.toISOString()).toBe('2026-09-04T16:30:00.000Z')
  })

  it('uses the interval as retry delay when it is shorter than an hour', async () => {
    const local = await registerScraper(app, baanknetId)
    await app.prisma.scraper.update({
      where: { id: local.id },
      data: { scheduleIntervalSeconds: 600, nextRunAt: null }
    })

    const crawlRunId = await startCrawlRun(app, local)
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(local.credential.keyId, local.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        contractVersion: '1.0',
        endedAt: '2026-09-04T15:30:00.000Z',
        lastAttemptedSequence: 0,
        lastAcknowledgedSequence: 0,
        error: {
          code: 'SOURCE_RETRY_EXHAUSTED',
          message: 'Down',
          retryable: true
        }
      }
    })
    expectSuccessEnvelope(response, 200)

    const updated = await app.prisma.scraper.findUniqueOrThrow({
      where: { id: local.id }
    })
    expect(updated.nextRunAt?.toISOString()).toBe('2026-09-04T15:40:00.000Z')
  })

  it('does not double-advance nextRunAt on complete replay', async () => {
    const local = await registerScraper(app, baanknetId)
    await app.prisma.scraper.update({
      where: { id: local.id },
      data: { scheduleIntervalSeconds: 3600, nextRunAt: null }
    })

    const crawlRunId = await startCrawlRun(app, local)
    const completePayload = {
      ...completeInventoryFixture,
      endedAt: '2026-09-04T15:30:00.000Z',
      lastSequence: 0,
      submittedRecordCount: 0,
      discoveredCount: 0,
      locallyRejectedCount: 0,
      isComplete: true
    }
    const idempotencyKey = randomUUID()
    const headers = {
      'content-type': 'application/json',
      ...bearerHeader(local.credential.keyId, local.credential.secret),
      'idempotency-key': idempotencyKey
    }

    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers,
      payload: completePayload
    })
    expectSuccessEnvelope(first, 200)

    const second = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers,
      payload: completePayload
    })
    expectSuccessEnvelope(second, 200)

    const updated = await app.prisma.scraper.findUniqueOrThrow({
      where: { id: local.id }
    })
    expect(updated.nextRunAt?.toISOString()).toBe('2026-09-04T16:30:00.000Z')
  })
})
