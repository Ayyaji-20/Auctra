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
import { createUserInGroup } from '../helpers/rbac'
import {
  deleteTestUser,
  loginAsAdminHeader,
  loginHeaders
} from '../helpers/authSession'
import { getAdminUserId, testEmail } from '../helpers/testDatabase'
import { scraperBearerToken } from '../../src/lib/scraperCredential'
import type { BatchResponseData } from '../../src/modules/ingestion/contracts/v1/batch'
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

const unsafeErrorPattern = /stack|ZodError|received (undefined|null)/i

function runStartPayload(clientRunId = randomUUID()) {
  return { ...runStartFixture, clientRunId }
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

async function submitBatch(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper,
  crawlRunId: string,
  payload: Record<string, unknown>
) {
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
  return expectSuccessEnvelope(response, 201)
}

describe('ingestion operational queries', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminAuth!: Record<string, string>
  let baanknetId!: string
  let scraper!: RegisteredScraper

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
    baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)
  })

  afterAll(async () => {
    await app.close()
  })

  it('lists own runs for a scraper and ignores cross-scraper filters', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const other = await registerScraper(app, baanknetId)
    await startCrawlRun(app, other)

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs?scraperId=${other.id}`,
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    const body = expectSuccessEnvelope(response, 200) as {
      data: { items: Array<{ crawlRunId: string; scraperId: string }> }
      meta: { nextCursor?: string | null }
    }
    expect(body.data.items.some((item) => item.crawlRunId === crawlRunId)).toBe(
      true
    )
    expect(body.data.items.every((item) => item.scraperId === scraper.id)).toBe(
      true
    )
    expect(body.data.items.some((item) => item.scraperId === other.id)).toBe(
      false
    )
  })

  it('returns foreign run and batch as 404 for another scraper', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchPayload = {
      ...batchSingleFixture,
      batchId: `foreign-${randomUUID().slice(0, 8)}`
    }
    await submitBatch(app, scraper, crawlRunId, batchPayload)

    const other = await registerScraper(app, baanknetId)
    const headers = bearerHeader(
      other.credential.keyId,
      other.credential.secret
    )

    const run = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}`,
      headers
    })
    expectErrorEnvelope(run, 404, 'RUN_NOT_FOUND')

    const batches = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers
    })
    expectErrorEnvelope(batches, 404, 'RUN_NOT_FOUND')
  })

  it('allows an operator with ingestion:read to filter runs by source and status', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs?sourceId=${baanknetId}&status=STARTED&scraperId=${scraper.id}`,
      headers: adminAuth
    })
    const body = expectSuccessEnvelope(response, 200) as {
      data: {
        items: Array<{ crawlRunId: string; sourceCode: string; status: string }>
      }
    }
    expect(body.data.items.some((item) => item.crawlRunId === crawlRunId)).toBe(
      true
    )
    expect(
      body.data.items.every((item) => item.sourceCode === 'BAANKNET')
    ).toBe(true)
    expect(body.data.items.every((item) => item.status === 'STARTED')).toBe(
      true
    )
  })

  it('returns 403 when a human lacks ingestion:read', async () => {
    const opsUser = await createUserInGroup(app, {
      groupCode: 'PROPERTY_OPERATIONS',
      displayName: 'Property Ops'
    })
    try {
      const headers = await loginHeaders(app, opsUser.email!)
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/ingestion/runs',
        headers
      })
      expectErrorEnvelope(response, 403, 'FORBIDDEN')
    } finally {
      await app.prisma.userGroupMember.deleteMany({
        where: { userId: opsUser.id }
      })
      await deleteTestUser(app.prisma, opsUser.id)
    }
  })

  it('returns 401 without authentication', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/runs'
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('paginates runs deterministically with bounded pages', async () => {
    await startCrawlRun(app, scraper)
    await startCrawlRun(app, scraper)

    const first = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/runs?limit=1',
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    const firstBody = expectSuccessEnvelope(first, 200) as unknown as {
      data: { items: Array<{ crawlRunId: string }> }
      meta: { nextCursor: string | null }
    }
    expect(firstBody.data.items).toHaveLength(1)
    expect(firstBody.meta.nextCursor).toBeTruthy()

    const second = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs?limit=1&cursor=${encodeURIComponent(firstBody.meta.nextCursor!)}`,
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    const secondBody = expectSuccessEnvelope(second, 200) as unknown as {
      data: { items: Array<{ crawlRunId: string }> }
      meta: { nextCursor: string | null }
    }
    expect(secondBody.data.items).toHaveLength(1)
    expect(secondBody.data.items[0]!.crawlRunId).not.toBe(
      firstBody.data.items[0]!.crawlRunId
    )
  })

  it('reconciles run detail counts with stored rows after a mixed batch', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchPayload = {
      ...batchMixedFixture,
      batchId: `mixed-${randomUUID().slice(0, 8)}`
    }
    await submitBatch(app, scraper, crawlRunId, batchPayload)

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}`,
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as CrawlRunDetailOut

    expect(data.reconciliation.batchCount).toBe(1)
    expect(data.reconciliation.candidateCount).toBe(2)
    expect(data.reconciliation.countersMatch).toBe(true)
    expect(data.receivedCount).toBe(2)
    expect(data.validCount).toBe(1)
    expect(data.invalidCount).toBe(1)
  })

  it('returns batch detail outcomes that match accepted batch results', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchId = `detail-${randomUUID().slice(0, 8)}`
    const sourceRecordId = `BN-DETAIL-${randomUUID().slice(0, 8)}`
    const batchPayload = {
      ...batchSingleFixture,
      batchId,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId
        }
      ]
    }
    const accepted = await submitBatch(app, scraper, crawlRunId, batchPayload)
    const acceptedData = accepted.data as BatchResponseData

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches/${batchId}`,
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      batchId: string
      results: Array<
        BatchResponseData['results'][number] & { workflowStatus: string }
      >
    }
    expect(data.batchId).toBe(batchId)
    expect(data.results).toEqual(
      acceptedData.results.map((result) => ({
        ...result,
        workflowStatus: result.status === 'VALID' ? 'DRAFT' : result.status
      }))
    )
  })

  it('keeps batch detail acceptance outcomes immutable after workflow mutation', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchId = `detail-immutable-${randomUUID().slice(0, 8)}`
    const batchPayload = { ...batchSingleFixture, batchId }
    const accepted = await submitBatch(app, scraper, crawlRunId, batchPayload)
    const acceptedData = accepted.data as BatchResponseData

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { batch: { crawlRunId, batchId } }
    })
    await app.prisma.ingestionCandidate.update({
      where: { id: candidate.id },
      data: { status: 'REJECTED', version: { increment: 1 } }
    })

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches/${batchId}`,
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      results: Array<{
        status: string
        workflowStatus: string
      }>
    }

    expect(data.results[0]).toMatchObject({
      status: 'VALID',
      workflowStatus: 'REJECTED'
    })
    expect(data.results[0]?.status).toBe(acceptedData.results[0]?.status)
  })

  it('persists scraper version and close reconciliation counts on run detail', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      ...batchSingleFixture,
      batchId: `reconcile-${randomUUID().slice(0, 8)}`
    })

    await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        contractVersion: '1.0',
        endedAt: '2026-08-15T09:30:00Z',
        lastSequence: 1,
        discoveredCount: 12,
        submittedRecordCount: 1,
        locallyRejectedCount: 3,
        isComplete: false
      }
    })

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}`,
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as CrawlRunDetailOut

    expect(data.scraperVersion).toBe(runStartFixture.scraperVersion)
    expect(data.reconciliation.discoveredCount).toBe(12)
    expect(data.reconciliation.locallyRejectedCount).toBe(3)
  })

  it('lists candidate summaries without raw payload fields', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchId = `candidates-${randomUUID().slice(0, 8)}`
    await submitBatch(app, scraper, crawlRunId, {
      ...batchMixedFixture,
      batchId
    })

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}/candidates?status=INVALID`,
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    const body = expectSuccessEnvelope(response, 200) as {
      data: {
        items: Array<{
          status: string
          errors: Array<{ code: string; message: string; path: string }>
        }>
      }
    }
    expect(body.data.items.length).toBeGreaterThan(0)
    expect(body.data.items.every((item) => item.status === 'INVALID')).toBe(
      true
    )

    const responseText = JSON.stringify(body)
    expect(responseText).not.toContain('rawData')
    expect(responseText).not.toContain('normalizedData')

    for (const item of body.data.items) {
      for (const error of item.errors) {
        expect(Object.keys(error).sort()).toEqual(['code', 'message', 'path'])
        expect(error.message).not.toMatch(unsafeErrorPattern)
      }
    }
  })

  it('does not leak bearer secrets in query responses or logs', async () => {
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
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}`,
      headers: bearerHeader(
        localScraper.credential.keyId,
        localScraper.credential.secret
      )
    })
    expectSuccessEnvelope(response, 200)

    const responseText = JSON.stringify(response.json())
    expect(responseText).not.toContain(localScraper.credential.secret)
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
