import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectSuccessEnvelope } from '../helpers/envelope'
import {
  getBaanknetSourceId,
  seedApprovedListing
} from '../helpers/cataloguePersistence'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import { getAdminUserId } from '../helpers/testDatabase'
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

const changedAuctionFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/record.changed-auction-fields.json'
    ),
    'utf8'
  )
)

const fingerprintRecordFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/record.fingerprint-identity.json'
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
      clientRunId: randomUUID()
    }
  })
  const body = expectSuccessEnvelope(response, 201)
  return body.data as { crawlRunId: string }
}

async function submitBatch(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper,
  crawlRunId: string,
  payload: {
    contractVersion: string
    batchId: string
    sequence: number
    records: unknown[]
  }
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
  const body = expectSuccessEnvelope(response, 201)
  return body
}

describe('Source listing observation (#23)', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string
  let baanknetSourceId!: string
  let scraper!: RegisteredScraper

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    baanknetSourceId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetSourceId)
  })

  afterAll(async () => {
    await app.close()
  })

  it('links repeat observations to one listing without duplicates', async () => {
    const sourceRecordId = `BN-REPEAT-${randomUUID().slice(0, 8)}`
    const { listing } = await seedApprovedListing(app.prisma, adminId, {
      sourceId: baanknetSourceId,
      sourceRecordId,
      identityHash: 'a'.repeat(64),
      contentHash: 'b'.repeat(64)
    })

    const record = {
      ...batchSingleFixture.records[0],
      recordKey: `BAANKNET:${sourceRecordId}`,
      sourceRecordId
    }

    const { crawlRunId } = await startCrawlRun(app, scraper)

    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: `repeat-1-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [record]
    })

    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: `repeat-2-${randomUUID().slice(0, 8)}`,
      sequence: 2,
      records: [record]
    })

    const listings = await app.prisma.sourceListing.findMany({
      where: { sourceId: baanknetSourceId, sourceRecordId }
    })
    expect(listings).toHaveLength(1)
    expect(listings[0]?.id).toBe(listing.id)
    expect(listings[0]?.lastSeenAt.toISOString()).toBe(
      '2026-08-15T08:31:00.000Z'
    )

    const candidates = await app.prisma.ingestionCandidate.findMany({
      where: { linkedSourceListingId: listing.id },
      orderBy: { createdAt: 'asc' }
    })
    expect(candidates).toHaveLength(2)
    expect(candidates.every((row) => row.status === 'APPROVED')).toBe(true)
    expect(
      candidates.every((row) => row.linkedPropertyId === listing.propertyId)
    ).toBe(true)

    const autoAckAudits = await app.prisma.auditEvent.findMany({
      where: {
        action: 'CANDIDATE_AUTO_ACKNOWLEDGED',
        targetId: { in: candidates.map((row) => row.id) }
      }
    })
    expect(autoAckAudits).toHaveLength(2)
    expect(autoAckAudits[0]?.afterData).toMatchObject({
      resolution: 'EXISTING_UNCHANGED',
      decision: 'NO_CHANGE'
    })

    const auctionsForListing = await app.prisma.auction.count({
      where: { sourceListingId: listing.id }
    })
    expect(auctionsForListing).toBe(0)
  })

  it('updates listing content hash and records a change audit event', async () => {
    const sourceRecordId = `BN-CHANGE-${randomUUID().slice(0, 8)}`
    const { listing } = await seedApprovedListing(app.prisma, adminId, {
      sourceId: baanknetSourceId,
      sourceRecordId,
      identityHash: 'a'.repeat(64),
      contentHash: 'b'.repeat(64)
    })

    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: `changed-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [
        {
          ...changedAuctionFixture,
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId
        }
      ]
    })

    const updated = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: listing.id }
    })
    expect(updated.contentHash).toBe('b'.repeat(64))

    const audits = await app.prisma.auditEvent.findMany({
      where: {
        targetType: 'source_listing',
        targetId: listing.id,
        action: 'SOURCE_LISTING_OBSERVATION_CHANGED'
      }
    })
    expect(audits.length).toBeGreaterThanOrEqual(1)
    expect(audits[0]?.afterData).toMatchObject({
      resolution: 'EXISTING_CHANGED'
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { recordKey: `BAANKNET:${sourceRecordId}` },
      orderBy: { createdAt: 'desc' }
    })
    expect(candidate.contentHash).toBe('e'.repeat(64))
    expect(candidate.status).toBe('DRAFT')
  })

  it('supersedes a queued change when a newer observation returns to catalogue data', async () => {
    const sourceRecordId = `BN-REVERT-${randomUUID().slice(0, 8)}`
    const adminId = await getAdminUserId(app.prisma)
    const { property, listing } = await seedApprovedListing(
      app.prisma,
      adminId,
      {
        sourceId: baanknetSourceId,
        sourceRecordId,
        identityHash: 'a'.repeat(64),
        contentHash: 'b'.repeat(64)
      }
    )

    const changedRun = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, changedRun.crawlRunId, {
      contractVersion: '1.0',
      batchId: `revert-a2-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [
        {
          ...changedAuctionFixture,
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId,
          observedAt: '2026-08-16T08:31:00Z'
        }
      ]
    })

    const queuedChange = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, queueDisposition: 'QUEUE' },
      orderBy: { observedAt: 'desc' }
    })
    expect(queuedChange.reviewCaseId).toBeTruthy()
    expect(queuedChange.contentHash).toBe('e'.repeat(64))

    const revertedRun = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, revertedRun.crawlRunId, {
      contractVersion: '1.0',
      batchId: `revert-a1-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId,
          observedAt: '2026-08-17T08:31:00Z'
        }
      ]
    })

    const supersededCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: queuedChange.reviewCaseId! }
    })
    const oldChange = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: queuedChange.id }
    })
    const revertedObservation =
      await app.prisma.ingestionCandidate.findFirstOrThrow({
        where: {
          sourceRecordId,
          observedAt: new Date('2026-08-17T08:31:00Z')
        }
      })
    const currentListing = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: listing.id }
    })
    const currentProperty = await app.prisma.property.findUniqueOrThrow({
      where: { id: property.id }
    })

    expect(supersededCase.status).toBe('SUPERSEDED')
    expect(oldChange.queueDisposition).toBe('HIDDEN_DUPLICATE')
    expect(oldChange.status).toBe('DUPLICATE')
    expect(revertedObservation.queueDisposition).toBe('RESOLVED')
    expect(revertedObservation.reviewCaseId).toBe(supersededCase.id)
    expect(
      await app.prisma.ingestionCandidate.count({
        where: { reviewCaseId: supersededCase.id, queueDisposition: 'QUEUE' }
      })
    ).toBe(0)
    expect(currentListing.contentHash).toBe('b'.repeat(64))
    expect(currentProperty.status).toBe(property.status)
    expect(currentProperty.title).toBe(property.title)
  })

  it('does not create catalogue rows on first observation and dedupes repeat crawl runs in review queue', async () => {
    const sourceRecordId = `BN-BOOT-${randomUUID().slice(0, 8)}`
    const record = {
      ...batchSingleFixture.records[0],
      recordKey: `BAANKNET:${sourceRecordId}`,
      sourceRecordId
    }

    const runA = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, runA.crawlRunId, {
      contractVersion: '1.0',
      batchId: `boot-a-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [record]
    })

    const listings = await app.prisma.sourceListing.findMany({
      where: { sourceId: baanknetSourceId, sourceRecordId }
    })
    expect(listings).toHaveLength(0)

    const candidateA = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { recordKey: `BAANKNET:${sourceRecordId}` },
      orderBy: { createdAt: 'asc' }
    })
    expect(candidateA.status).toBe('DRAFT')
    expect(candidateA.linkedSourceListingId).toBeNull()
    expect(candidateA.linkedPropertyId).toBeNull()

    const observedAudit = await app.prisma.auditEvent.findFirst({
      where: {
        action: 'CANDIDATE_OBSERVED',
        targetId: candidateA.id
      }
    })
    expect(observedAudit?.afterData).toMatchObject({
      resolution: 'NEW_UNLINKED',
      linkage: 'NO_MATCH'
    })

    const runB = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, runB.crawlRunId, {
      contractVersion: '1.0',
      batchId: `boot-b-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [record]
    })

    const listingsAfter = await app.prisma.sourceListing.findMany({
      where: { sourceId: baanknetSourceId, sourceRecordId }
    })
    expect(listingsAfter).toHaveLength(0)

    const candidates = await app.prisma.ingestionCandidate.findMany({
      where: { recordKey: `BAANKNET:${sourceRecordId}` },
      orderBy: { createdAt: 'asc' }
    })
    expect(candidates).toHaveLength(2)
    expect(candidates[0]?.status).toBe('DRAFT')
    expect(candidates[1]?.status).toBe('DUPLICATE')
    expect(candidates[1]?.queueDisposition).toBe('HIDDEN_DUPLICATE')

    const autoAck = await app.prisma.auditEvent.findFirst({
      where: {
        action: 'CANDIDATE_AUTO_ACKNOWLEDGED',
        targetId: candidates[1]?.id
      }
    })
    expect(autoAck?.afterData).toMatchObject({
      decision: 'DUPLICATE_OBSERVATION'
    })
  })

  it('allows a source observation to revert to a previous content hash after an intervening change', async () => {
    const sourceRecordId = `BN-REVERT-${randomUUID().slice(0, 8)}`
    const recordKey = `BAANKNET:${sourceRecordId}`

    // A1: first observation
    const recordA1 = {
      ...batchSingleFixture.records[0],
      recordKey,
      sourceRecordId,
      observedAt: '2026-08-15T08:31:00Z'
    }

    // A1 repeated: this should be recognized as a duplicate.
    const repeatedA1 = {
      ...recordA1,
      observedAt: '2026-08-15T08:31:30Z'
    }

    // A2: the source changes its auction details.
    const recordA2 = {
      ...changedAuctionFixture,
      recordKey,
      sourceRecordId,
      observedAt: '2026-08-15T08:32:00Z'
    }

    // A1 returns after A2.
    const revertedA1 = {
      ...recordA1,
      observedAt: '2026-08-15T08:33:00Z'
    }

    const { crawlRunId } = await startCrawlRun(app, scraper)

    // Submit A1 first so the review case is created.
    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: `reversion-1-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [recordA1]
    })

    // Find the case created for the first observation.
    const initialCandidate =
      await app.prisma.ingestionCandidate.findFirstOrThrow({
        where: { recordKey },
        orderBy: { createdAt: 'asc' },
        select: {
          reviewCaseId: true
        }
      })

    expect(initialCandidate.reviewCaseId).not.toBeNull()

    // Simulate submission for approval. Subsequent observations must coexist
    // with existing queued candidates instead of overwriting them.
    await app.prisma.reviewCase.update({
      where: { id: initialCandidate.reviewCaseId! },
      data: {
        submittedForApprovalAt: new Date('2026-08-15T08:31:15.000Z')
      }
    })

    const subsequentObservations = [repeatedA1, recordA2, revertedA1]

    for (const [index, record] of subsequentObservations.entries()) {
      const sequence = index + 2

      await submitBatch(app, scraper, crawlRunId, {
        contractVersion: '1.0',
        batchId: `reversion-${sequence}-${randomUUID().slice(0, 8)}`,
        sequence,
        records: [record]
      })

      if (index === 1) {
        await app.prisma.reviewCase.update({
          where: { id: initialCandidate.reviewCaseId! },
          data: {
            submittedForApprovalAt: new Date('2026-08-15T08:32:30.000Z')
          }
        })
      }
    }

    const candidates = await app.prisma.ingestionCandidate.findMany({
      where: { recordKey },
      select: {
        id: true,
        status: true,
        queueDisposition: true,
        contentHash: true,
        observedAt: true,
        reviewCaseId: true
      }
    })

    expect(candidates).toHaveLength(4)

    // Exactly one candidate should represent the current active observation.

    const queued = candidates.filter(
      (candidate) => candidate.queueDisposition === 'QUEUE'
    )

    expect(queued).toHaveLength(3)

    const latestQueued = queued.reduce((latest, current) => {
      if (current.observedAt > latest.observedAt) {
        return current
      }

      if (
        current.observedAt.getTime() === latest.observedAt.getTime() &&
        current.id > latest.id
      ) {
        return current
      }

      return latest
    })

    expect(latestQueued.contentHash).toBe('b'.repeat(64))
    expect(latestQueued.observedAt.toISOString()).toBe(
      '2026-08-15T08:33:00.000Z'
    )

    expect(
      new Set(candidates.map((candidate) => candidate.reviewCaseId)).size
    ).toBe(1)

    expect(
      candidates.filter(
        (candidate) => candidate.queueDisposition === 'HIDDEN_DUPLICATE'
      )
    ).toHaveLength(1)
  })

  it('keeps first observations unlinked until human approval', async () => {
    const sourceRecordId = `BN-MISSING-${randomUUID().slice(0, 8)}`
    const record = {
      ...batchSingleFixture.records[0],
      recordKey: `BAANKNET:${sourceRecordId}`,
      sourceRecordId
    }

    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: `unlinked-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [record]
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { recordKey: `BAANKNET:${sourceRecordId}` },
      orderBy: { createdAt: 'desc' }
    })
    expect(candidate.status).toBe('DRAFT')
    expect(candidate.linkedSourceListingId).toBeNull()
    expect(candidate.linkedPropertyId).toBeNull()

    const listings = await app.prisma.sourceListing.findMany({
      where: { sourceId: baanknetSourceId, sourceRecordId }
    })
    expect(listings).toHaveLength(0)

    const audits = await app.prisma.auditEvent.findMany({
      where: {
        targetType: 'ingestion_candidate',
        targetId: candidate.id,
        action: 'CANDIDATE_OBSERVED'
      }
    })
    expect(audits.length).toBeGreaterThanOrEqual(1)
    expect(audits[0]?.afterData).toMatchObject({
      resolution: 'NEW_UNLINKED',
      linkage: 'NO_MATCH'
    })
  })

  it('links fingerprint identity listings using fallback hash', async () => {
    const fingerprint =
      `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`.slice(
        0,
        64
      )
    const { listing } = await seedApprovedListing(app.prisma, adminId, {
      sourceId: baanknetSourceId,
      sourceRecordId: null,
      fallbackIdentityHash: fingerprint,
      identityHash: 'a'.repeat(64),
      contentHash: 'b'.repeat(64)
    })

    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: `fingerprint-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [
        {
          ...fingerprintRecordFixture,
          identity: {
            strategy: 'FINGERPRINT',
            fallbackFingerprint: fingerprint,
            fingerprintVersion: '1'
          }
        }
      ]
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { recordKey: 'BAANKNET:FP-001' },
      orderBy: { createdAt: 'desc' }
    })
    expect(candidate.linkedSourceListingId).toBe(listing.id)
    expect(candidate.status).toBe('APPROVED')

    const audits = await app.prisma.auditEvent.findMany({
      where: {
        targetId: candidate.id,
        action: 'CANDIDATE_AUTO_ACKNOWLEDGED'
      }
    })
    expect(audits.length).toBeGreaterThanOrEqual(1)
    expect(audits[0]?.afterData).toMatchObject({
      resolution: 'EXISTING_UNCHANGED'
    })
  })

  it('stages reactivation for review without mutating archived listing pre-approval', async () => {
    const sourceRecordId = `BN-ARCHIVE-${randomUUID().slice(0, 8)}`
    const { listing } = await seedApprovedListing(app.prisma, adminId, {
      sourceId: baanknetSourceId,
      sourceRecordId,
      identityHash: 'a'.repeat(64),
      contentHash: 'b'.repeat(64),
      status: 'ARCHIVED'
    })

    const record = {
      ...batchSingleFixture.records[0],
      recordKey: `BAANKNET:${sourceRecordId}`,
      sourceRecordId
    }

    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: `reactivate-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [record]
    })

    const updated = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: listing.id }
    })
    expect(updated.status).toBe('ARCHIVED')
    expect(updated.archivedAt).not.toBeNull()

    const audits = await app.prisma.auditEvent.findMany({
      where: {
        targetId: listing.id,
        action: 'SOURCE_LISTING_REACTIVATED'
      }
    })
    expect(audits.length).toBeGreaterThanOrEqual(1)
    expect(audits[0]?.afterData).toMatchObject({
      resolution: 'REACTIVATED',
      staged: true
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { recordKey: `BAANKNET:${sourceRecordId}` },
      orderBy: { createdAt: 'desc' }
    })
    expect(candidate.status).toBe('DRAFT')
    expect(candidate.reviewCaseId).not.toBeNull()
  })
})
