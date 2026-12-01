import type { Prisma } from '@prisma/client'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import {
  getBaanknetSourceId,
  seedApprovedListing,
  createTestAuction
} from '../helpers/cataloguePersistence'
import { loginAsCreatedGroupMember, loginAsGroup } from '../helpers/rbac'
import {
  approveThroughSeededWorkflow,
  decideReviewCaseStep,
  submitReviewCaseForApproval
} from '../helpers/approvalFlow'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  persistableNotice,
  persistablePhoto
} from '../helpers/persistableDocuments'
import * as s3Client from '../../src/infra/s3'
const changedAuctionFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/record.changed-auction-fields.json'
    ),
    'utf8'
  )
)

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

/**
 * The fixture record with its own address line, so cross-source matching (which groups
 * by address) never merges unrelated test records into one review case.
 */
function fixtureRecordAt(sourceRecordId: string): Record<string, unknown> {
  const base = batchSingleFixture.records[0]
  return {
    ...base,
    property: {
      ...base.property,
      address: {
        ...base.property.address,
        line1: `source address ${sourceRecordId}`
      }
    }
  }
}

async function submitBatch(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper,
  crawlRunId: string,
  sourceRecordId: string,
  record: Record<string, unknown> = fixtureRecordAt(sourceRecordId)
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
      ...batchSingleFixture,
      batchId: `batch-rc-${randomUUID().slice(0, 8)}`,
      records: [
        {
          ...record,
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId
        }
      ]
    }
  })
  expectSuccessEnvelope(response, 201)
}

describe('operations review cases', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let scraper!: RegisteredScraper
  let opsAuth!: Record<string, string>
  let legalAuth!: Record<string, string>
  let bankAuth!: Record<string, string>
  let financeAuth!: Record<string, string>
  let baanknetSourceId!: string
  let adminId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    baanknetSourceId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetSourceId)
    opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    legalAuth = (await loginAsCreatedGroupMember(app, 'LEGAL')).headers
    bankAuth = (await loginAsCreatedGroupMember(app, 'BANK')).headers
    financeAuth = (await loginAsCreatedGroupMember(app, 'FINANCE')).headers
  })

  afterAll(async () => {
    await app.close()
  })

  async function ingestPendingCandidate(
    sourceRecordId = `BN-RC-${randomUUID().slice(0, 8)}`,
    record?: Record<string, unknown>
  ) {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, sourceRecordId, record)
    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })
    expect(candidate.reviewCaseId).toBeTruthy()
    return { candidate, sourceRecordId }
  }

  async function useSameAddressAs(
    fromCandidateId: string,
    toCandidateId: string
  ) {
    const from = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: fromCandidateId }
    })
    const to = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: toCandidateId }
    })
    const addressOf = (data: unknown) =>
      (data as { property: { address: Record<string, unknown> } }).property
        .address
    const withAddress = (data: unknown, address: Record<string, unknown>) => {
      const record = data as { property: Record<string, unknown> }
      return {
        ...record,
        property: { ...record.property, address }
      } as Prisma.InputJsonValue
    }
    await app.prisma.ingestionCandidate.update({
      where: { id: to.id },
      data: {
        rawData: withAddress(to.rawData, addressOf(from.rawData)),
        normalizedData: withAddress(
          to.normalizedData,
          addressOf(from.normalizedData)
        )
      }
    })
  }

  it('lists grouped review cases for ingested observations', async () => {
    await ingestPendingCandidate()

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/reviewCases',
      headers: opsAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      items: Array<{ reviewCaseId: string; contributionCount: number }>
      total: number
    }

    expect(data.total).toBeGreaterThan(0)
    expect(data.items.length).toBeGreaterThan(0)
    expect(data.items[0]?.contributionCount).toBeGreaterThanOrEqual(1)
  })

  it('returns merged review case detail with candidate linkage', async () => {
    const { candidate } = await ingestPendingCandidate()

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/reviewCases/${candidate.reviewCaseId}`,
      headers: opsAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      reviewCase: { id: string; version: number; status: string }
      contributions: Array<{ candidateId: string }>
      mergedDraft: Record<string, unknown>
      conflicts: unknown[]
    }

    expect(data.reviewCase.id).toBe(candidate.reviewCaseId)
    expect(data.reviewCase.status).toBe('OPEN')
    expect(data.contributions.some((c) => c.candidateId === candidate.id)).toBe(
      true
    )
    expect(data.mergedDraft).toBeTruthy()
    expect(data.conflicts).toEqual([])
  })

  it('returns signed document previews on review case detail', async () => {
    const sourceRecordId = `BN-RC-DOCS-${randomUUID().slice(0, 8)}`
    const base = batchSingleFixture.records[0]
    const { candidate } = await ingestPendingCandidate(sourceRecordId, {
      ...base,
      property: {
        ...base.property,
        address: {
          ...base.property.address,
          line1: `source address ${sourceRecordId}`
        }
      }
    })
    const seed = randomUUID()
    const photo = persistablePhoto(seed)
    const notice = persistableNotice(seed)
    const stored = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: candidate.id }
    })
    await app.prisma.ingestionCandidate.update({
      where: { id: candidate.id },
      data: {
        rawData: {
          ...(stored.rawData as Record<string, unknown>),
          documents: [photo, notice]
        },
        normalizedData: {
          ...(stored.normalizedData as Record<string, unknown>),
          documents: [photo, notice]
        }
      }
    })

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/reviewCases/${candidate.reviewCaseId}`,
      headers: opsAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      documents: Array<{
        checksumSha256: string
        defaultIsPublic: boolean
        url: string | null
      }>
    }

    expect(data.documents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checksumSha256: photo.checksumSha256,
          defaultIsPublic: true,
          url: expect.stringContaining('X-Amz-Signature=')
        }),
        expect.objectContaining({
          checksumSha256: notice.checksumSha256,
          defaultIsPublic: false,
          url: expect.stringContaining('X-Amz-Signature=')
        })
      ])
    )
    expect(JSON.stringify(data.documents)).not.toContain('storageKey')
  })

  it('creates one open case for concurrent matching observations', async () => {
    const sourceRecordId = `BN-RC-CONCURRENT-${randomUUID().slice(0, 8)}`
    await seedApprovedListing(app.prisma, adminId, {
      sourceId: baanknetSourceId,
      sourceRecordId,
      identityHash: 'a'.repeat(64),
      contentHash: 'b'.repeat(64)
    })
    const [firstRun, secondRun] = await Promise.all([
      startCrawlRun(app, scraper),
      startCrawlRun(app, scraper)
    ])

    await Promise.all([
      submitBatch(
        app,
        scraper,
        firstRun.crawlRunId,
        sourceRecordId,
        changedAuctionFixture
      ),
      submitBatch(
        app,
        scraper,
        secondRun.crawlRunId,
        sourceRecordId,
        changedAuctionFixture
      )
    ])

    const candidates = await app.prisma.ingestionCandidate.findMany({
      where: { sourceRecordId },
      orderBy: { createdAt: 'asc' }
    })
    const reviewCaseIds = new Set(
      candidates.map((candidate) => candidate.reviewCaseId)
    )
    const queueDispositions = candidates.map(
      (candidate) => candidate.queueDisposition
    )

    expect(candidates).toHaveLength(2)
    expect(reviewCaseIds.size).toBe(1)
    expect(reviewCaseIds.has(null)).toBe(false)
    expect(queueDispositions).toContain('QUEUE')
    expect(queueDispositions).toContain('HIDDEN_DUPLICATE')
    expect(
      candidates.filter((candidate) => candidate.status === 'DRAFT')
    ).toHaveLength(1)
    expect(
      candidates.filter((candidate) => candidate.status === 'DUPLICATE')
    ).toHaveLength(1)
  })

  it('approves a review case and resolves attached candidates', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    const data = await approveThroughSeededWorkflow(app, {
      reviewCaseId: reviewCase.id,
      version: reviewCase.version,
      opsAuth,
      legalAuth,
      bankAuth,
      financeAuth
    })

    expect(data.reviewCase.status).toBe('APPROVED')
    expect(data.contributions.every((c) => c.status === 'APPROVED')).toBe(true)

    const approvedCandidate =
      await app.prisma.ingestionCandidate.findUniqueOrThrow({
        where: { id: candidate.id }
      })
    const auctionCount = await app.prisma.auction.count({
      where: { sourceListingId: approvedCandidate.linkedSourceListingId! }
    })
    expect(auctionCount).toBe(1)

    const replay = await decideReviewCaseStep(app, financeAuth, reviewCase.id, {
      version: data.reviewCase.version,
      decision: 'APPROVE',
      reasonCode: 'DATA_REVIEWED'
    })
    expectSuccessEnvelope(replay, 200)
  })

  it('approves a review case with document visibility in the same transaction', async () => {
    const { candidate } = await ingestPendingCandidate()
    const seed = randomUUID()
    const photo = persistablePhoto(seed)
    const notice = persistableNotice(seed)
    const stored = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: candidate.id }
    })
    await app.prisma.ingestionCandidate.update({
      where: { id: candidate.id },
      data: {
        rawData: {
          ...(stored.rawData as Record<string, unknown>),
          documents: [photo, notice]
        },
        normalizedData: {
          ...(stored.normalizedData as Record<string, unknown>),
          documents: [photo, notice]
        }
      }
    })
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    const data = await approveThroughSeededWorkflow(app, {
      reviewCaseId: reviewCase.id,
      version: reviewCase.version,
      opsAuth,
      legalAuth,
      bankAuth,
      financeAuth,
      documents: [{ checksumSha256: photo.checksumSha256, isPublic: false }]
    })

    const rows = await app.prisma.propertyDocument.findMany({
      where: { propertyId: data.reviewCase.canonicalPropertyId! }
    })
    expect(rows.find((row) => row.documentType === 'PHOTO')).toMatchObject({
      reviewStatus: 'APPROVED',
      isPublic: false
    })
    expect(rows.find((row) => row.documentType === 'NOTICE')).toMatchObject({
      reviewStatus: 'APPROVED',
      isPublic: false
    })
  })

  it('returns 400 when review-case approval documents use an unknown checksum', async () => {
    const { candidate } = await ingestPendingCandidate()
    const photo = persistablePhoto(randomUUID())
    const stored = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: candidate.id }
    })
    await app.prisma.ingestionCandidate.update({
      where: { id: candidate.id },
      data: {
        rawData: {
          ...(stored.rawData as Record<string, unknown>),
          documents: [photo]
        },
        normalizedData: {
          ...(stored.normalizedData as Record<string, unknown>),
          documents: [photo]
        }
      }
    })
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    )
    const version = (submitted.data as { reviewCase: { version: number } })
      .reviewCase.version
    expectSuccessEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
        version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    )
    expectSuccessEnvelope(
      await decideReviewCaseStep(app, bankAuth, reviewCase.id, {
        version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    )
    const response = await decideReviewCaseStep(
      app,
      financeAuth,
      reviewCase.id,
      {
        version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED',
        documents: [{ checksumSha256: 'c'.repeat(64), isPublic: true }]
      }
    )
    expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
  })

  it('invalidates case selections when a contribution is corrected', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    const draft = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/reviewCases/${reviewCase.id}/draft`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: reviewCase.version,
        fieldSelections: {
          'property.title': 'Draft title'
        }
      }
    })
    expectSuccessEnvelope(draft, 200)

    const correction = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/candidates/${candidate.id}`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: candidate.version,
        reasonCode: 'DATA_FIX',
        corrections: {
          property: { title: 'Corrected title' }
        }
      }
    })
    expectSuccessEnvelope(correction, 200)

    const updatedCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCase.id }
    })
    expect(updatedCase.version).toBe(reviewCase.version + 2)
    expect(updatedCase.fieldSelections).toBeNull()
  })

  it('separate keeps the latest observed candidate on the case and bumps the version once', async () => {
    const older = await ingestPendingCandidate()
    const newer = await ingestPendingCandidate()
    await useSameAddressAs(older.candidate.id, newer.candidate.id)
    await app.prisma.ingestionCandidate.update({
      where: { id: older.candidate.id },
      data: { observedAt: new Date('2026-01-01T00:00:00Z') }
    })
    await app.prisma.ingestionCandidate.update({
      where: { id: newer.candidate.id },
      data: { observedAt: new Date('2026-02-01T00:00:00Z') }
    })
    // Merge the older listing's case into the newer one's case.
    const target = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: newer.candidate.reviewCaseId! }
    })
    const merged = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${target.id}/merge`,
        headers: { ...opsAuth, 'content-type': 'application/json' },
        payload: {
          version: target.version,
          sourceReviewCaseId: older.candidate.reviewCaseId
        }
      }),
      200
    ).data as { reviewCase: { version: number } }

    const separated = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${target.id}/separate`,
        headers: opsAuth
      }),
      200
    ).data as {
      reviewCase: { version: number }
      contributions: Array<{ candidateId: string }>
    }
    expect(separated.reviewCase.version).toBe(merged.reviewCase.version + 1)
    expect(separated.contributions.map((item) => item.candidateId)).toEqual([
      newer.candidate.id
    ])
    const moved = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: older.candidate.id }
    })
    expect(moved.reviewCaseId).not.toBe(target.id)
    expect(moved.reviewCaseId).not.toBe(older.candidate.reviewCaseId)
  })

  it('merges cases without collapsing their source listings', async () => {
    const first = await ingestPendingCandidate()
    const second = await ingestPendingCandidate()
    // Precondition: two open cases describing the same house. Intake would group
    // same-address records into one case, so align the address after intake.
    await useSameAddressAs(first.candidate.id, second.candidate.id)
    const target = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: first.candidate.reviewCaseId! }
    })
    const source = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: second.candidate.reviewCaseId! }
    })

    const merge = await app.inject({
      method: 'POST',
      url: `/api/v1/operations/reviewCases/${target.id}/merge`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: target.version,
        sourceReviewCaseId: source.id
      }
    })
    const mergedBody = expectSuccessEnvelope(merge, 200)
    const merged = mergedBody.data as {
      reviewCase: { version: number; caseType: string }
      contributions: Array<{ candidateId: string }>
      conflicts: Array<{ path: string }>
    }
    expect(merged.reviewCase.caseType).toBe('CROSS_SOURCE_ENRICHMENT')
    expect(merged.contributions).toHaveLength(2)
    expect(merged.conflicts).toEqual([])

    await approveThroughSeededWorkflow(app, {
      reviewCaseId: target.id,
      version: merged.reviewCase.version,
      opsAuth,
      legalAuth,
      bankAuth,
      financeAuth
    })

    const candidates = await app.prisma.ingestionCandidate.findMany({
      where: {
        id: { in: [first.candidate.id, second.candidate.id] }
      }
    })
    expect(
      new Set(candidates.map((candidate) => candidate.linkedPropertyId)).size
    ).toBe(1)
    expect(
      new Set(candidates.map((candidate) => candidate.linkedSourceListingId))
        .size
    ).toBe(2)

    const superseded = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: source.id }
    })
    expect(superseded.status).toBe('SUPERSEDED')
  })

  it('rejects a review case without catalogue changes', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })
    const propertyCountBefore = await app.prisma.property.count()

    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    )
    const version = (submitted.data as { reviewCase: { version: number } })
      .reviewCase.version
    const response = await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
      version,
      decision: 'REJECT',
      reasonCode: 'DUPLICATE_REJECTED',
      reasonNote: 'Duplicate listing'
    })
    expectSuccessEnvelope(response, 200)
    expect(await app.prisma.property.count()).toBe(propertyCountBefore)

    const updated = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: candidate.id }
    })
    expect(updated.status).toBe('REJECTED')
  })

  it('allows only one concurrent draft update for a review case version', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })
    const updateDraft = (title: string) =>
      app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/reviewCases/${reviewCase.id}/draft`,
        headers: { ...opsAuth, 'content-type': 'application/json' },
        payload: {
          version: reviewCase.version,
          fieldSelections: { 'property.title': title }
        }
      })

    const responses = await Promise.all([
      updateDraft('Concurrent draft A'),
      updateDraft('Concurrent draft B')
    ])
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 409
    ])
    expectErrorEnvelope(
      responses.find((response) => response.statusCode === 409)!,
      409,
      'VERSION_CONFLICT'
    )

    const stored = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCase.id }
    })
    expect(stored.version).toBe(reviewCase.version + 1)
  })

  it('allows only one concurrent decision for a review case version', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    )
    const version = (submitted.data as { reviewCase: { version: number } })
      .reviewCase.version
    const decide = () =>
      decideReviewCaseStep(app, legalAuth, reviewCase.id, {
        version,
        decision: 'REJECT',
        reasonCode: 'OPERATOR_DECISION',
        reasonNote: 'Rejected in concurrent test'
      })

    const responses = await Promise.all([decide(), decide()])
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 409
    ])

    const audits = await app.prisma.auditEvent.count({
      where: {
        targetType: 'review_case',
        targetId: reviewCase.id,
        action: 'REVIEW_CASE_REJECTED'
      }
    })
    expect(audits).toBe(1)
  })

  it('rejects stale draft and merge versions without changing either case', async () => {
    const first = await ingestPendingCandidate()
    const second = await ingestPendingCandidate()
    const target = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: first.candidate.reviewCaseId! }
    })
    const source = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: second.candidate.reviewCaseId! }
    })

    const staleDraft = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/reviewCases/${target.id}/draft`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: target.version + 1,
        fieldSelections: { 'property.title': 'Stale draft' }
      }
    })
    expectErrorEnvelope(staleDraft, 409, 'VERSION_CONFLICT')

    const staleMerge = await app.inject({
      method: 'POST',
      url: `/api/v1/operations/reviewCases/${target.id}/merge`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: target.version + 1,
        sourceReviewCaseId: source.id
      }
    })
    expectErrorEnvelope(staleMerge, 409, 'VERSION_CONFLICT')

    const [storedTarget, storedSource] = await Promise.all([
      app.prisma.reviewCase.findUniqueOrThrow({ where: { id: target.id } }),
      app.prisma.reviewCase.findUniqueOrThrow({ where: { id: source.id } })
    ])
    expect(storedTarget).toMatchObject({
      version: target.version,
      status: 'OPEN',
      fieldSelections: null
    })
    expect(storedSource).toMatchObject({
      version: source.version,
      status: 'OPEN'
    })
  })

  it('submits a same-portal update to an existing property without conflicts', async () => {
    const sourceRecordId = `BN-RC-CONFLICT-${randomUUID().slice(0, 8)}`
    await seedApprovedListing(app.prisma, adminId, {
      sourceId: baanknetSourceId,
      sourceRecordId,
      identityHash: 'a'.repeat(64),
      contentHash: 'b'.repeat(64)
    })
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(
      app,
      scraper,
      crawlRunId,
      sourceRecordId,
      changedAuctionFixture
    )
    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    const response = await submitReviewCaseForApproval(
      app,
      opsAuth,
      reviewCase.id,
      reviewCase.version
    )
    expectSuccessEnvelope(response, 200)
  })

  it('exposes workflow metrics for operators', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/workflowMetrics',
      headers: opsAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      openReviewCaseCount: number
      pendingCandidateCount: number
    }

    expect(data.openReviewCaseCount).toBeGreaterThanOrEqual(0)
    expect(data.pendingCandidateCount).toBeGreaterThanOrEqual(0)
  })

  it('returns 409 on stale review case version', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    )
    const version = (submitted.data as { reviewCase: { version: number } })
      .reviewCase.version
    const response = await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
      version: version + 5,
      decision: 'REJECT',
      reasonCode: 'OPERATOR_DECISION',
      reasonNote: 'Stale version'
    })
    expectErrorEnvelope(response, 409, 'VERSION_CONFLICT')
  })

  it('exposes catalogue diff and enriches merged draft for existing properties', async () => {
    const sourceRecordId = `BN-RC-EXIST-${randomUUID().slice(0, 8)}`
    const { listing, property } = await seedApprovedListing(
      app.prisma,
      adminId,
      {
        sourceId: baanknetSourceId,
        sourceRecordId,
        identityHash: 'a'.repeat(64),
        contentHash: 'b'.repeat(64)
      }
    )
    await app.prisma.property.update({
      where: { id: property.id },
      data: { locality: 'Bommasandra' }
    })
    await createTestAuction(app.prisma, {
      propertyId: property.id,
      sourceListingId: listing.id
    })

    const { crawlRunId } = await startCrawlRun(app, scraper)
    const ingestionResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        contractVersion: '1.0',
        batchId: `batch-existing-${randomUUID().slice(0, 8)}`,
        sequence: 1,
        records: [
          {
            ...changedAuctionFixture,
            recordKey: `BAANKNET:${sourceRecordId}`,
            sourceRecordId,
            property: {
              ...changedAuctionFixture.property,
              address: {
                ...changedAuctionFixture.property.address,
                locality: 'HSR Layout'
              }
            }
          }
        ]
      }
    })
    expectSuccessEnvelope(ingestionResponse, 201)
    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })
    expect(candidate.reviewCaseId).toBeTruthy()
    expect(candidate.linkedSourceListingId).toBe(listing.id)

    const detailResponse = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/reviewCases/${candidate.reviewCaseId}`,
      headers: opsAuth
    })
    const detailBody = expectSuccessEnvelope(detailResponse, 200)
    const detail = detailBody.data as {
      existingCatalogue: {
        property: { id: string } | null
        auction: { reservePrice: string } | null
      }
      fieldDiff: { auction: Array<{ path: string; changed: boolean }> }
      proposedCatalogueDiff: {
        auction: Array<{ path: string; changed: boolean }>
      }
      union: {
        conflicts: Array<{ path: string }>
        fields: Array<{ path: string; catalogueValue: unknown }>
      }
      mergedDraft: { auction?: { reservePrice?: { amount: string } } }
    }

    expect(detail.existingCatalogue.property?.id).toBe(property.id)
    expect(detail.existingCatalogue.auction?.reservePrice).toBe('1500000')
    expect(detail.fieldDiff.auction.some((entry) => entry.changed)).toBe(true)
    expect(
      detail.union.fields.some(
        (field) => field.path === 'auction.reservePrice.amount'
      )
    ).toBe(true)
    expect(
      detail.union.conflicts.some(
        (conflict) => conflict.path === 'auction.reservePrice.amount'
      )
    ).toBe(false)
    const localityField = detail.union.fields.find(
      (field) => field.path === 'property.address.locality'
    )
    expect(localityField?.catalogueValue).toBe('Bommasandra')
    expect(
      detail.union.conflicts.some(
        (conflict) => conflict.path === 'property.address.locality'
      )
    ).toBe(false)

    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    const fieldSelections = Object.fromEntries(
      detail.union.conflicts.map((conflict) => [
        conflict.path,
        { __choice: 'incoming' as const }
      ])
    )

    const draftResponse = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/reviewCases/${reviewCase.id}/draft`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: reviewCase.version,
        fieldSelections
      }
    })
    const draftBody = expectSuccessEnvelope(draftResponse, 200)
    const draft = draftBody.data as {
      proposedCatalogueDiff: {
        auction: Array<{ path: string; changed: boolean }>
      }
      mergedDraft: { auction?: { reservePrice?: { amount: string } } }
    }

    expect(
      draft.proposedCatalogueDiff.auction.find(
        (entry) => entry.path === 'auction.reservePrice'
      )?.changed
    ).toBe(true)
    expect(draft.mergedDraft.auction?.reservePrice?.amount).toBe('6000000.00')

    await approveThroughSeededWorkflow(app, {
      reviewCaseId: reviewCase.id,
      version: reviewCase.version + 1,
      opsAuth,
      legalAuth,
      bankAuth,
      financeAuth
    })

    const auction = await app.prisma.auction.findFirstOrThrow({
      where: { sourceListingId: listing.id }
    })
    expect(auction.reservePrice.toString()).toBe('6000000')
  })

  it('merges a portal update to an approved property without conflicts', async () => {
    const { candidate, sourceRecordId } = await ingestPendingCandidate()
    const created = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })
    await approveThroughSeededWorkflow(app, {
      reviewCaseId: created.id,
      version: created.version,
      opsAuth,
      legalAuth,
      bankAuth,
      financeAuth
    })
    const approved = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: candidate.id }
    })
    expect(approved.status).toBe('APPROVED')

    const base = fixtureRecordAt(sourceRecordId) as {
      property: { address: Record<string, unknown> }
      auction: Record<string, unknown>
      hashes: Record<string, unknown>
    }
    const changed = {
      ...base,
      property: {
        ...base.property,
        address: { ...base.property.address, locality: 'HSR Layout' }
      },
      auction: {
        ...base.auction,
        reservePrice: { amount: '6000000.00', currency: 'INR' }
      },
      hashes: {
        ...base.hashes,
        listingHash: 'c'.repeat(64),
        auctionHash: 'd'.repeat(64)
      }
    }
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, sourceRecordId, changed)

    const update = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })
    const updateCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: update.reviewCaseId! }
    })
    expect(updateCase.caseType).toBe('UPDATE')

    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/reviewCases/${updateCase.id}`,
        headers: opsAuth
      }),
      200
    ).data as {
      existingCatalogue: { property: { reference: string } | null }
      union: { conflicts: Array<{ path: string }> }
      mergedDraft: {
        property?: { address?: { locality?: string } }
        auction?: { reservePrice?: { amount: string } }
      }
    }
    expect(detail.union.conflicts).toEqual([])
    expect(detail.existingCatalogue.property?.reference).toMatch(/^PROP-\d{6}$/)
    expect(detail.mergedDraft.property?.address?.locality).toBe('HSR Layout')
    expect(detail.mergedDraft.auction?.reservePrice?.amount).toBe('6000000.00')

    await approveThroughSeededWorkflow(app, {
      reviewCaseId: updateCase.id,
      version: updateCase.version,
      opsAuth,
      legalAuth,
      bankAuth,
      financeAuth
    })
    const property = await app.prisma.property.findUniqueOrThrow({
      where: { id: approved.linkedPropertyId! }
    })
    expect(property.locality).toBe('HSR Layout')
    const auction = await app.prisma.auction.findFirstOrThrow({
      where: { sourceListingId: approved.linkedSourceListingId! }
    })
    expect(auction.reservePrice.toString()).toBe('6000000')
  })

  async function approvedUpdateOfLiveProperty(options?: {
    stopBeforeFinalApproval?: boolean
  }) {
    const { candidate, sourceRecordId } = await ingestPendingCandidate()
    const created = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })
    await approveThroughSeededWorkflow(app, {
      reviewCaseId: created.id,
      version: created.version,
      opsAuth,
      legalAuth,
      bankAuth,
      financeAuth
    })
    const approved = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: candidate.id }
    })
    const propertyId = approved.linkedPropertyId!
    await app.prisma.property.update({
      where: { id: propertyId },
      data: { status: 'ACTIVE', publishedAt: new Date() }
    })

    const base = fixtureRecordAt(sourceRecordId) as {
      property: { address: Record<string, unknown> }
      auction: Record<string, unknown>
      hashes: Record<string, unknown>
    }
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, sourceRecordId, {
      ...base,
      property: {
        ...base.property,
        address: { ...base.property.address, locality: 'HSR Layout' }
      },
      hashes: { ...base.hashes, listingHash: 'e'.repeat(64) }
    })
    const update = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })
    const updateCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: update.reviewCaseId! }
    })
    if (options?.stopBeforeFinalApproval) {
      const submitted = expectSuccessEnvelope(
        await submitReviewCaseForApproval(
          app,
          opsAuth,
          updateCase.id,
          updateCase.version
        ),
        200
      ).data as { reviewCase: { version: number } }
      expectSuccessEnvelope(
        await decideReviewCaseStep(app, legalAuth, updateCase.id, {
          version: submitted.reviewCase.version,
          decision: 'APPROVE',
          reasonCode: 'DATA_REVIEWED'
        }),
        200
      )
      expectSuccessEnvelope(
        await decideReviewCaseStep(app, bankAuth, updateCase.id, {
          version: submitted.reviewCase.version,
          decision: 'APPROVE',
          reasonCode: 'DATA_REVIEWED'
        }),
        200
      )
      const queued = await app.prisma.ingestionCandidate.findFirstOrThrow({
        where: { reviewCaseId: updateCase.id, queueDisposition: 'QUEUE' }
      })
      return {
        propertyId,
        reviewCaseId: updateCase.id,
        sourceRecordId,
        base,
        candidateId: queued.id,
        candidateVersion: queued.version,
        reviewVersion: submitted.reviewCase.version
      }
    }
    await approveThroughSeededWorkflow(app, {
      reviewCaseId: updateCase.id,
      version: updateCase.version,
      opsAuth,
      legalAuth,
      bankAuth,
      financeAuth
    })
    return { propertyId, reviewCaseId: updateCase.id, sourceRecordId, base }
  }

  it('holds an approved update to a live property until a publisher publishes it', async () => {
    const { propertyId, reviewCaseId } = await approvedUpdateOfLiveProperty()

    const waiting = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    expect(waiting.status).toBe('OPEN')
    expect(waiting.awaitingPublishAt).not.toBeNull()
    const before = await app.prisma.property.findUniqueOrThrow({
      where: { id: propertyId }
    })
    expect(before.locality).not.toBe('HSR Layout')

    const publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
    const catalogue = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/properties/${before.publicId}`,
        headers: publisherAuth
      }),
      200
    ).data as {
      updateReady: boolean
      pendingUpdate: {
        reviewCaseId: string
        fields: Array<{ path: string; value: unknown; catalogueValue: unknown }>
      } | null
    }
    expect(catalogue.updateReady).toBe(true)
    expect(catalogue.pendingUpdate?.reviewCaseId).toBe(reviewCaseId)
    expect(
      catalogue.pendingUpdate?.fields.find(
        (field) => field.path === 'property.address.locality'
      )?.value
    ).toBe('HSR Layout')

    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${propertyId}/publication`,
        headers: { ...publisherAuth, 'content-type': 'application/json' },
        payload: { action: 'PUBLISH', version: before.version }
      }),
      200
    )
    const after = await app.prisma.property.findUniqueOrThrow({
      where: { id: propertyId }
    })
    expect(after.status).toBe('ACTIVE')
    expect(after.locality).toBe('HSR Layout')
    const closed = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    expect(closed.status).toBe('APPROVED')
    expect(
      await app.prisma.auditEvent.findFirst({
        where: {
          action: 'PROPERTY_UPDATE_PUBLISHED',
          targetId: propertyId
        }
      })
    ).not.toBeNull()
  })

  it('sends a waiting update back to review when the portal changes again', async () => {
    const { reviewCaseId, sourceRecordId, base } =
      await approvedUpdateOfLiveProperty()
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, sourceRecordId, {
      ...base,
      property: {
        ...base.property,
        address: { ...base.property.address, locality: 'Koramangala' }
      },
      observedAt: new Date(Date.now() + 60_000).toISOString(),
      hashes: { ...base.hashes, listingHash: 'f'.repeat(64) }
    })

    const reset = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    expect(reset.status).toBe('OPEN')
    expect(reset.awaitingPublishAt).toBeNull()
    expect(reset.recrawlReset).toBe(true)
  })

  it('lets a publisher send a waiting update back to the steward', async () => {
    const { propertyId, reviewCaseId } = await approvedUpdateOfLiveProperty()
    const property = await app.prisma.property.findUniqueOrThrow({
      where: { id: propertyId }
    })
    const publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')

    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${propertyId}/publication`,
        headers: { ...publisherAuth, 'content-type': 'application/json' },
        payload: {
          action: 'SEND_BACK_UPDATE',
          version: property.version,
          note: 'Locality looks wrong'
        }
      }),
      200
    )

    const reopened = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    expect(reopened.status).toBe('OPEN')
    expect(reopened.awaitingPublishAt).toBeNull()
    expect(reopened.submittedForApprovalAt).toBeNull()
    const unchanged = await app.prisma.property.findUniqueOrThrow({
      where: { id: propertyId }
    })
    expect(unchanged.locality).not.toBe('HSR Layout')

    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/reviewCases/${reviewCaseId}`,
        headers: opsAuth
      }),
      200
    ).data as {
      approval: { feedback: { reasonNote: string; groupName: string } | null }
    }
    expect(detail.approval.feedback).toMatchObject({
      reasonNote: 'Locality looks wrong',
      groupName: 'Publisher'
    })
  })

  it('does not attach a document when sign-off lands during the save', async () => {
    const ready = await approvedUpdateOfLiveProperty({
      stopBeforeFinalApproval: true
    })
    const checksumSha256 = 'c'.repeat(64)
    const ensureBucket = vi
      .spyOn(s3Client, 'ensureS3BucketExists')
      .mockResolvedValue(undefined)
    const presign = vi
      .spyOn(s3Client, 'createPresignedPutUrl')
      .mockResolvedValue('https://s3.test/presigned-put')
    let releaseHead: (size: number) => void = () => undefined
    const headReached = new Promise<void>((resolve) => {
      vi.spyOn(s3Client, 'headObjectByteSize').mockImplementation(
        () =>
          new Promise((resolveSize) => {
            releaseHead = resolveSize
            resolve()
          })
      )
    })

    try {
      const minted = expectSuccessEnvelope(
        await app.inject({
          method: 'POST',
          url: `/api/v1/operations/candidates/${ready.candidateId}/documents/upload-url`,
          headers: { ...financeAuth, 'content-type': 'application/json' },
          payload: {
            version: ready.candidateVersion,
            assetKind: 'DOCUMENT',
            originalFilename: 'during-signoff.pdf',
            mimeType: 'application/pdf',
            byteSize: 256,
            checksumSha256
          }
        }),
        200
      ).data as { assetId: string }

      const completing = app.inject({
        method: 'POST',
        url: `/api/v1/operations/candidates/${ready.candidateId}/documents/complete`,
        headers: { ...financeAuth, 'content-type': 'application/json' },
        payload: {
          version: ready.candidateVersion,
          assetId: minted.assetId,
          checksumSha256,
          byteSize: 256
        }
      })
      await headReached

      expectSuccessEnvelope(
        await decideReviewCaseStep(app, financeAuth, ready.reviewCaseId, {
          version: ready.reviewVersion,
          decision: 'APPROVE',
          reasonCode: 'DATA_REVIEWED'
        }),
        200
      )
      releaseHead(256)

      expectErrorEnvelope(await completing, 409, 'REVIEW_CASE_AWAITING_PUBLISH')
      const stored = await app.prisma.ingestionCandidate.findUniqueOrThrow({
        where: { id: ready.candidateId }
      })
      expect(JSON.stringify(stored.normalizedData)).not.toContain(
        'during-signoff.pdf'
      )
      expect(stored.version).toBe(ready.candidateVersion)
      const asset = await app.prisma.ingestionAssetUpload.findUniqueOrThrow({
        where: { id: minted.assetId }
      })
      expect(asset.status).toBe('PENDING')
      const signed = await app.prisma.reviewCase.findUniqueOrThrow({
        where: { id: ready.reviewCaseId }
      })
      expect(signed.awaitingPublishAt).not.toBeNull()
    } finally {
      ensureBucket.mockRestore()
      presign.mockRestore()
      vi.mocked(s3Client.headObjectByteSize).mockRestore()
    }
  })

  it('refuses draft, correction and document edits after signoff', async () => {
    const { reviewCaseId } = await approvedUpdateOfLiveProperty()
    const waiting = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { reviewCaseId, queueDisposition: 'QUEUE' }
    })

    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/reviewCases/${reviewCaseId}/draft`,
        headers: { ...opsAuth, 'content-type': 'application/json' },
        payload: {
          version: waiting.version,
          fieldSelections: { 'property.title': 'Changed after signoff' }
        }
      }),
      409,
      'REVIEW_CASE_AWAITING_PUBLISH'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${candidate.id}`,
        headers: { ...financeAuth, 'content-type': 'application/json' },
        payload: {
          version: candidate.version,
          reasonCode: 'DATA_FIX',
          corrections: { property: { title: 'Changed after signoff' } }
        }
      }),
      409,
      'REVIEW_CASE_AWAITING_PUBLISH'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/candidates/${candidate.id}/documents/upload-url`,
        headers: { ...opsAuth, 'content-type': 'application/json' },
        payload: {
          version: candidate.version,
          assetKind: 'DOCUMENT',
          originalFilename: 'after-signoff.pdf',
          mimeType: 'application/pdf',
          byteSize: 1024,
          checksumSha256: 'a'.repeat(64)
        }
      }),
      409,
      'REVIEW_CASE_AWAITING_PUBLISH'
    )

    const unchanged = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    expect(unchanged.awaitingPublishAt).not.toBeNull()
    expect(unchanged.version).toBe(waiting.version)
  })

  it('rejects a send-back made against a different property version', async () => {
    const { propertyId, reviewCaseId } = await approvedUpdateOfLiveProperty()
    const property = await app.prisma.property.findUniqueOrThrow({
      where: { id: propertyId }
    })
    const publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${propertyId}/publication`,
        headers: { ...publisherAuth, 'content-type': 'application/json' },
        payload: {
          action: 'SEND_BACK_UPDATE',
          version: property.version + 1,
          note: 'Stale page'
        }
      }),
      409,
      'VERSION_CONFLICT'
    )
    const waiting = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    expect(waiting.awaitingPublishAt).not.toBeNull()
  })

  it('does not publish an update that was sent back', async () => {
    const { propertyId, reviewCaseId } = await approvedUpdateOfLiveProperty()
    const property = await app.prisma.property.findUniqueOrThrow({
      where: { id: propertyId }
    })
    const publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${propertyId}/publication`,
        headers: { ...publisherAuth, 'content-type': 'application/json' },
        payload: {
          action: 'SEND_BACK_UPDATE',
          version: property.version,
          note: 'Check the locality'
        }
      }),
      200
    )

    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${propertyId}/publication`,
        headers: { ...publisherAuth, 'content-type': 'application/json' },
        payload: { action: 'PUBLISH', version: property.version }
      }),
      409,
      'VERSION_CONFLICT'
    )
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    expect(reviewCase.status).toBe('OPEN')
    expect(reviewCase.awaitingPublishAt).toBeNull()
  })

  it('does not publish when approval was reset but the waiting marker remains', async () => {
    const { propertyId, reviewCaseId } = await approvedUpdateOfLiveProperty()
    const property = await app.prisma.property.findUniqueOrThrow({
      where: { id: propertyId }
    })
    await app.prisma.reviewCaseApprovalStep.updateMany({
      where: { reviewCaseId },
      data: { status: 'CANCELLED' }
    })
    const publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')

    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${propertyId}/publication`,
        headers: { ...publisherAuth, 'content-type': 'application/json' },
        payload: { action: 'PUBLISH', version: property.version }
      }),
      409,
      'REVIEW_CASE_APPROVAL_RESET'
    )
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    expect(reviewCase.status).toBe('OPEN')
    expect(reviewCase.awaitingPublishAt).not.toBeNull()
    const unchanged = await app.prisma.property.findUniqueOrThrow({
      where: { id: propertyId }
    })
    expect(unchanged.locality).not.toBe('HSR Layout')
  })

  it('lists a waiting update without scanning the published catalogue page', async () => {
    const { propertyId } = await approvedUpdateOfLiveProperty()
    const publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
    const listed = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/operations/properties/waiting-updates?limit=100',
        headers: publisherAuth
      }),
      200
    ).data as { items: Array<{ propertyId: string; updateReady: boolean }> }
    expect(listed.items.some((item) => item.propertyId === propertyId)).toBe(
      true
    )
    expect(
      listed.items.find((item) => item.propertyId === propertyId)?.updateReady
    ).toBe(true)

    const badCursor = Buffer.from(
      JSON.stringify({ sortValue: 'not-a-date', id: 'x' })
    ).toString('base64url')
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/properties/waiting-updates?cursor=${badCursor}`,
        headers: publisherAuth
      }),
      400,
      'INVALID_CURSOR'
    )
  })

  it('rejects a draft case with candidate:review before submit', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    const response = await decideReviewCaseStep(app, opsAuth, reviewCase.id, {
      version: reviewCase.version,
      decision: 'REJECT',
      reasonCode: 'DUPLICATE_REJECTED',
      reasonNote: 'Not a real listing'
    })
    expectSuccessEnvelope(response, 200)

    const listed = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/operations/reviewCases?status=REJECTED',
        headers: opsAuth
      }),
      200
    ).data as { total: number; items: Array<{ reviewCaseId: string }> }
    expect(listed.total).toBeGreaterThan(0)
    expect(
      listed.items.some((item) => item.reviewCaseId === reviewCase.id)
    ).toBe(true)
  })

  it('requires candidate:approve to reject after submit', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    ).data as { reviewCase: { version: number } }

    expectErrorEnvelope(
      await decideReviewCaseStep(app, opsAuth, reviewCase.id, {
        version: submitted.reviewCase.version,
        decision: 'REJECT',
        reasonCode: 'DUPLICATE_REJECTED',
        reasonNote: 'Too late for review-only'
      }),
      403,
      'FORBIDDEN'
    )
  })

  it('returns SEARCH_UNAVAILABLE when Elasticsearch search fails', async () => {
    const search = vi
      .spyOn(app.elasticsearch, 'search')
      .mockRejectedValueOnce(new Error('es down'))

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/reviewCases?limit=1',
      headers: opsAuth
    })

    search.mockRestore()
    expectErrorEnvelope(response, 503, 'SEARCH_UNAVAILABLE')
  })

  it('returns city and bank facets from the open queue', async () => {
    await ingestPendingCandidate()
    const data = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/operations/reviewCases?includeFacets=true&limit=1',
        headers: opsAuth
      }),
      200
    ).data as { facets: { cities: string[]; banks: string[] } }
    expect(Array.isArray(data.facets.cities)).toBe(true)
    expect(Array.isArray(data.facets.banks)).toBe(true)
    expect(data.facets.cities).toContain('Bengaluru')
    expect(data.facets.banks).toContain('Union Bank')
  })

  it('records the steward step when the merged record is not yet a catalogue draft', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    ).data as { reviewCase: { version: number } }
    const propertyCountBefore = await app.prisma.property.count()

    const blankCity = (value: unknown) => {
      const copy = structuredClone(value) as {
        property?: { address?: { city?: string } }
      }
      if (copy.property?.address) {
        copy.property.address.city = ''
      }
      return copy
    }
    await app.prisma.ingestionCandidate.update({
      where: { id: candidate.id },
      data: {
        rawData: blankCity(candidate.rawData) as object,
        normalizedData: blankCity(candidate.normalizedData) as object
      }
    })

    const legal = expectSuccessEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
        version: submitted.reviewCase.version,
        decision: 'APPROVE'
      }),
      200
    ).data as {
      reviewCase: {
        version: number
        status: string
        canonicalPropertyId: string | null
      }
      approval: { items: Array<{ name: string; status: string }> }
    }
    expect(legal.reviewCase.status).toBe('OPEN')
    expect(legal.reviewCase.canonicalPropertyId).toBeNull()
    expect(legal.approval.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Legal', status: 'APPROVED' })
      ])
    )

    const bank = expectSuccessEnvelope(
      await decideReviewCaseStep(app, bankAuth, reviewCase.id, {
        version: legal.reviewCase.version,
        decision: 'APPROVE'
      }),
      200
    ).data as {
      reviewCase: { status: string; canonicalPropertyId: string | null }
      approval: { items: Array<{ name: string; status: string }> }
    }
    expect(bank.reviewCase.status).toBe('OPEN')
    expect(bank.reviewCase.canonicalPropertyId).toBeNull()
    expect(bank.approval.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Bank', status: 'APPROVED' })
      ])
    )
    expect(await app.prisma.property.count()).toBe(propertyCountBefore)
  })
})
