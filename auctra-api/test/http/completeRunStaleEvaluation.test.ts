import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import { loginAsAdminHeader } from '../helpers/authSession'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  getBaanknetSourceId,
  seedScopedActiveListing
} from '../helpers/cataloguePersistence'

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

const completeInventoryFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/complete.inventory-complete.json'
    ),
    'utf8'
  )
)

const inventoryScope = {
  city: 'Bengaluru',
  bank: 'Union Bank'
}

async function startInventoryRun(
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
      scope: inventoryScope
    }
  })
  const body = expectSuccessEnvelope(response, 201)
  return (body.data as { crawlRunId: string }).crawlRunId
}

async function submitBatch(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper,
  crawlRunId: string,
  batchPayload: Record<string, unknown> = batchSingleFixture
) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
    headers: {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': randomUUID()
    },
    payload: {
      ...batchPayload,
      batchId: `stale-batch-${randomUUID().slice(0, 8)}`
    }
  })
  expectSuccessEnvelope(response, 201)
}

async function completeInventoryRun(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper,
  crawlRunId: string,
  options: {
    idempotencyKey?: string
    isComplete?: boolean
    lastSequence?: number
    submittedRecordCount?: number
  } = {}
) {
  const idempotencyKey = options.idempotencyKey ?? randomUUID()
  const lastSequence = options.lastSequence ?? 1
  const submittedRecordCount = options.submittedRecordCount ?? 1

  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/ingestion/runs/${crawlRunId}/complete`,
    headers: {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': idempotencyKey
    },
    payload: {
      ...completeInventoryFixture,
      lastSequence,
      submittedRecordCount,
      discoveredCount: submittedRecordCount,
      locallyRejectedCount: 0,
      isComplete: options.isComplete ?? true
    }
  })

  return { response, idempotencyKey }
}

describe('complete-run stale listing lifecycle', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string
  let adminAuth!: Record<string, string>
  let baanknetId!: string
  let scraper!: RegisteredScraper

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    adminAuth = await loginAsAdminHeader(app)
    baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)
  })

  afterAll(async () => {
    await app.close()
  })

  it('marks unseen ACTIVE listings in scope as STALE_CANDIDATE on INVENTORY complete', async () => {
    const seenSourceRecordId = `SEEN-${randomUUID().slice(0, 8)}`
    const unseen = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `UNSEEN-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })
    const seen = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: seenSourceRecordId,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })

    const crawlRunId = await startInventoryRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      ...batchSingleFixture,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${seenSourceRecordId}`,
          sourceRecordId: seenSourceRecordId
        }
      ]
    })
    const { response } = await completeInventoryRun(app, scraper, crawlRunId)
    expectSuccessEnvelope(response, 200)

    const staleListing = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: unseen.listing.id }
    })
    expect(staleListing.status).toBe('STALE_CANDIDATE')
    expect(staleListing.staleSinceRunId).toBe(crawlRunId)

    const activeListing = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: seen.listing.id }
    })
    expect(activeListing.status).toBe('ACTIVE')
    expect(activeListing.staleSinceRunId).toBeNull()

    const property = await app.prisma.property.findUniqueOrThrow({
      where: { id: unseen.property.id }
    })
    expect(property.status).toBe('DRAFT')
  })

  it('does not mark listings outside the run scope', async () => {
    const unseen = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `OUT-${randomUUID().slice(0, 8)}`,
      city: 'Mumbai',
      bankName: 'Union Bank'
    })

    const crawlRunId = await startInventoryRun(app, scraper)
    const { response } = await completeInventoryRun(app, scraper, crawlRunId, {
      lastSequence: 0,
      submittedRecordCount: 0
    })
    expectSuccessEnvelope(response, 200)

    const listing = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: unseen.listing.id }
    })
    expect(listing.status).toBe('ACTIVE')
  })

  it('does not evaluate stale listings for TARGETED complete', async () => {
    const unseen = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `TARGETED-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })

    const start = await app.inject({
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
        mode: 'TARGETED',
        scope: inventoryScope
      }
    })
    const crawlRunId = (
      expectSuccessEnvelope(start, 201).data as { crawlRunId: string }
    ).crawlRunId

    const complete = await app.inject({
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
    expectSuccessEnvelope(complete, 200)

    const listing = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: unseen.listing.id }
    })
    expect(listing.status).toBe('ACTIVE')
  })

  it('does not evaluate stale listings for partial inventory complete', async () => {
    const unseen = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `PARTIAL-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })

    const crawlRunId = await startInventoryRun(app, scraper)
    const { response } = await completeInventoryRun(app, scraper, crawlRunId, {
      isComplete: false,
      lastSequence: 0,
      submittedRecordCount: 0
    })
    expectSuccessEnvelope(response, 200)

    const listing = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: unseen.listing.id }
    })
    expect(listing.status).toBe('ACTIVE')
  })

  it('does not evaluate stale listings for unscoped inventory complete', async () => {
    const unseen = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `UNSCOPED-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })

    const start = await app.inject({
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
        scope: {}
      }
    })
    const crawlRunId = (
      expectSuccessEnvelope(start, 201).data as { crawlRunId: string }
    ).crawlRunId

    const { response } = await completeInventoryRun(app, scraper, crawlRunId, {
      lastSequence: 0,
      submittedRecordCount: 0
    })
    expectSuccessEnvelope(response, 200)

    const listing = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: unseen.listing.id }
    })
    expect(listing.status).toBe('ACTIVE')
  })

  it('does not evaluate stale listings when the run fails', async () => {
    const unseen = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `FAIL-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })

    const crawlRunId = await startInventoryRun(app, scraper)
    const fail = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/fail`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        contractVersion: '1.0',
        endedAt: '2026-08-15T09:00:00Z',
        lastAttemptedSequence: 0,
        lastAcknowledgedSequence: 0,
        error: {
          code: 'SCRAPER_ABORTED',
          message: 'Test failure',
          retryable: false
        }
      }
    })
    expectSuccessEnvelope(fail, 200)

    const listing = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: unseen.listing.id }
    })
    expect(listing.status).toBe('ACTIVE')
  })

  it('is idempotent on complete replay', async () => {
    const unseen = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `REPLAY-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })

    const crawlRunId = await startInventoryRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId)

    const idempotencyKey = randomUUID()
    const first = await completeInventoryRun(app, scraper, crawlRunId, {
      idempotencyKey
    })
    expectSuccessEnvelope(first.response, 200)

    const auditCountAfterFirst = await app.prisma.auditEvent.count({
      where: {
        targetId: unseen.listing.id,
        action: 'SOURCE_LISTING_MARKED_STALE'
      }
    })
    expect(auditCountAfterFirst).toBe(1)

    const replay = await completeInventoryRun(app, scraper, crawlRunId, {
      idempotencyKey
    })
    expectSuccessEnvelope(replay.response, 200)

    const auditCountAfterReplay = await app.prisma.auditEvent.count({
      where: {
        targetId: unseen.listing.id,
        action: 'SOURCE_LISTING_MARKED_STALE'
      }
    })
    expect(auditCountAfterReplay).toBe(1)
  })

  it('archives STALE_CANDIDATE listings through operations', async () => {
    const { listing } = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `ARCHIVE-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })

    await app.prisma.sourceListing.update({
      where: { id: listing.id },
      data: { status: 'STALE_CANDIDATE' }
    })

    const current = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: listing.id }
    })

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/sourceListings/${listing.id}/archive`,
      headers: {
        'content-type': 'application/json',
        ...adminAuth
      },
      payload: {
        version: current.version,
        reason: 'Confirmed removed from source'
      }
    })

    const body = expectSuccessEnvelope(response, 200)
    expect(body.data).toMatchObject({
      sourceListingId: listing.id,
      status: 'ARCHIVED',
      archiveReason: 'Confirmed removed from source'
    })

    const archived = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: listing.id }
    })
    expect(archived.status).toBe('ARCHIVED')
    expect(archived.archivedById).toBe(adminId)
    expect(archived.propertyId).toBe(listing.propertyId)
  })
})
