import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import {
  getBaanknetSourceId,
  seedApprovedListing
} from '../helpers/cataloguePersistence'
import { loginAsGroup } from '../helpers/rbac'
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

const batchAllInvalidFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.all-invalid-records.json'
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

describe('operations candidates review queue (#24)', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string
  let baanknetSourceId!: string
  let scraper!: RegisteredScraper
  let opsAuth!: Record<string, string>
  let publisherAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    baanknetSourceId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetSourceId)
    opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
  })

  afterAll(async () => {
    await app.close()
  })

  it('denies unauthenticated and unauthorized access', async () => {
    const unauth = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/candidates'
    })
    expectErrorEnvelope(unauth, 401, 'AUTHENTICATION_REQUIRED')

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/candidates',
      headers: publisherAuth
    })
    expectErrorEnvelope(forbidden, 403, 'FORBIDDEN')
  })

  it('returns a paginated list shape with default review inbox filter', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/candidates?limit=1',
      headers: opsAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      items: Array<{ status: string }>
      total: number
    }
    expect(Array.isArray(data.items)).toBe(true)
    expect(typeof data.total).toBe('number')
    expect(
      data.items.every((row) => ['DRAFT', 'INVALID'].includes(row.status))
    ).toBe(true)
    expect(
      (body.meta as { nextCursor?: string | null }).nextCursor
    ).not.toBeUndefined()
  })

  it('rejects invalid cursor and candidate id', async () => {
    const badCursor = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/candidates?cursor=not-a-cursor',
      headers: opsAuth
    })
    expectErrorEnvelope(badCursor, 400, 'INVALID_CURSOR')

    const badId = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/candidates/not-a-uuid',
      headers: opsAuth
    })
    expectErrorEnvelope(badId, 400, 'INVALID_REQUEST_BODY')
  })

  it('lists pending review candidates with filters and pagination', async () => {
    const repeatId = `BN-OPS-REPEAT-${randomUUID().slice(0, 8)}`
    const changedId = `BN-OPS-CHANGED-${randomUUID().slice(0, 8)}`
    const newId = `BN-OPS-NEW-${randomUUID().slice(0, 8)}`

    await seedApprovedListing(app.prisma, adminId, {
      sourceId: baanknetSourceId,
      sourceRecordId: repeatId,
      identityHash: 'a'.repeat(64),
      contentHash: 'b'.repeat(64)
    })
    const { listing: changedListing } = await seedApprovedListing(
      app.prisma,
      adminId,
      {
        sourceId: baanknetSourceId,
        sourceRecordId: changedId,
        identityHash: 'a'.repeat(64),
        contentHash: 'b'.repeat(64)
      }
    )

    const { crawlRunId } = await startCrawlRun(app, scraper)
    const mixedBatchId = `ops-mixed-${randomUUID().slice(0, 8)}`
    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: mixedBatchId,
      sequence: 1,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${repeatId}`,
          sourceRecordId: repeatId
        },
        {
          ...changedAuctionFixture,
          recordKey: `BAANKNET:${changedId}`,
          sourceRecordId: changedId
        },
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${newId}`,
          sourceRecordId: newId
        }
      ]
    })

    const defaultList = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?limit=2&crawlRunId=${crawlRunId}`,
      headers: opsAuth
    })
    const defaultBody = expectSuccessEnvelope(defaultList, 200)
    const defaultData = defaultBody.data as {
      items: Array<{
        candidateId: string
        status: string
        resolution: string | null
      }>
      total: number
    }
    expect(defaultData.total).toBe(2)
    expect(defaultData.items).toHaveLength(2)
    expect(defaultData.items.every((row) => row.status === 'DRAFT')).toBe(true)
    expect(
      defaultData.items.some((row) => row.resolution === 'EXISTING_CHANGED')
    ).toBe(true)
    expect(
      defaultData.items.some((row) => row.resolution === 'NEW_UNLINKED')
    ).toBe(true)

    const pageOne = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?limit=1&crawlRunId=${crawlRunId}`,
      headers: opsAuth
    })
    const pageOneBody = expectSuccessEnvelope(pageOne, 200)
    const pageOneData = pageOneBody.data as {
      items: Array<{ candidateId: string }>
    }
    const nextCursor = (pageOneBody.meta as { nextCursor?: string | null })
      .nextCursor
    expect(pageOneData.items).toHaveLength(1)
    expect(nextCursor).toBeTruthy()

    const pageTwo = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?limit=1&crawlRunId=${crawlRunId}&cursor=${encodeURIComponent(nextCursor!)}`,
      headers: opsAuth
    })
    const pageTwoBody = expectSuccessEnvelope(pageTwo, 200)
    const pageTwoData = pageTwoBody.data as {
      items: Array<{ candidateId: string }>
    }
    expect(pageTwoData.items.length).toBe(1)
    expect(pageTwoData.items[0]?.candidateId).not.toBe(
      pageOneData.items[0]?.candidateId
    )

    const approvedOnly = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?status=APPROVED&crawlRunId=${crawlRunId}`,
      headers: opsAuth
    })
    const approvedBody = expectSuccessEnvelope(approvedOnly, 200)
    const approvedData = approvedBody.data as {
      items: Array<{ status: string; resolution: string | null }>
      total: number
    }
    expect(approvedData.total).toBeGreaterThanOrEqual(1)
    expect(approvedData.items.every((row) => row.status === 'APPROVED')).toBe(
      true
    )
    expect(
      approvedData.items.some((row) => row.resolution === 'EXISTING_UNCHANGED')
    ).toBe(true)

    const sourceFiltered = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?sourceId=${baanknetSourceId}&crawlRunId=${crawlRunId}&resolution=EXISTING_CHANGED`,
      headers: opsAuth
    })
    const sourceBody = expectSuccessEnvelope(sourceFiltered, 200)
    const sourceData = sourceBody.data as {
      items: Array<{ resolution: string | null; candidateId: string }>
      total: number
    }
    expect(sourceData.total).toBeGreaterThanOrEqual(1)
    expect(
      sourceData.items.every((row) => row.resolution === 'EXISTING_CHANGED')
    ).toBe(true)

    const unlinkedFiltered = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?sourceId=${baanknetSourceId}&crawlRunId=${crawlRunId}&resolution=NEW_UNLINKED`,
      headers: opsAuth
    })
    const unlinkedBody = expectSuccessEnvelope(unlinkedFiltered, 200)
    const unlinkedData = unlinkedBody.data as {
      items: Array<{ resolution: string | null; sourceRecordId: string | null }>
      total: number
    }
    expect(unlinkedData.total).toBeGreaterThanOrEqual(1)
    expect(
      unlinkedData.items.every((row) => row.resolution === 'NEW_UNLINKED')
    ).toBe(true)
    expect(unlinkedData.items.some((row) => row.sourceRecordId === newId)).toBe(
      true
    )

    const batch = await app.prisma.ingestionBatch.findFirstOrThrow({
      where: { crawlRunId, batchId: mixedBatchId },
      include: { candidates: true }
    })
    expect(batch.validCount + batch.invalidCount).toBe(batch.recordCount)
    expect(batch.candidates).toHaveLength(batch.recordCount)
    expect(
      batch.candidates.filter((row) =>
        ['DRAFT', 'APPROVED'].includes(row.status)
      )
    ).toHaveLength(batch.validCount)
    expect(
      batch.candidates.filter((row) => row.status === 'INVALID')
    ).toHaveLength(batch.invalidCount)

    const run = await app.prisma.crawlRun.findUniqueOrThrow({
      where: { id: crawlRunId }
    })
    expect(run.validCount + run.invalidCount).toBe(run.receivedCount)
    expect(run.receivedCount).toBeGreaterThanOrEqual(batch.recordCount)

    const reviewScoped = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?crawlRunId=${crawlRunId}&limit=100`,
      headers: opsAuth
    })
    const reviewBody = expectSuccessEnvelope(reviewScoped, 200)
    const reviewData = reviewBody.data as { total: number }
    const reviewableInBatch = batch.candidates.filter((row) =>
      ['DRAFT', 'INVALID'].includes(row.status)
    ).length
    expect(reviewData.total).toBe(reviewableInBatch)

    const changedCandidate =
      await app.prisma.ingestionCandidate.findFirstOrThrow({
        where: { linkedSourceListingId: changedListing.id },
        orderBy: { createdAt: 'desc' }
      })

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates/${changedCandidate.id}`,
      headers: opsAuth
    })
    const detailBody = expectSuccessEnvelope(detail, 200)
    const detailData = detailBody.data as {
      candidate: { id: string; normalized: unknown; rawData?: unknown }
      sourceContext: {
        sourceCode: string
        crawlRunId: string
        sourcePropertyId: string | null
      }
      linkage: { linkage: string }
      observation: {
        resolution: string | null
        changeSummary: { contentChanged: boolean } | null
      }
      existingCatalogue: {
        sourceListing: { id: string } | null
        property: { id: string } | null
        auction: unknown
      }
      fieldDiff: { property: unknown[]; auction: unknown[] }
      possibleMatches: unknown[]
    }

    expect(detailData.candidate.id).toBe(changedCandidate.id)
    expect(detailData.candidate).not.toHaveProperty('rawData')
    expect(detailData.sourceContext.sourceCode).toBe('BAANKNET')
    expect(detailData.sourceContext.crawlRunId).toBe(crawlRunId)
    expect(detailData.sourceContext.sourcePropertyId).toBeNull()
    expect(detailData.linkage.linkage).toBe('LINKED')
    expect(detailData.observation.resolution).toBe('EXISTING_CHANGED')
    expect(detailData.observation.changeSummary?.contentChanged).toBe(true)
    expect(detailData.existingCatalogue.sourceListing?.id).toBe(
      changedListing.id
    )
    expect(detailData.existingCatalogue.property?.id).toBeTruthy()
    expect(detailData.fieldDiff.property.length).toBeGreaterThan(0)
    expect(detailData.possibleMatches).toEqual([])
  })

  it('returns an empty list when filters match no candidates', async () => {
    const emptyRunId = randomUUID()
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?crawlRunId=${emptyRunId}&status=DRAFT`,
      headers: opsAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    expect(body.data).toMatchObject({ items: [], total: 0 })
    expect((body.meta as { nextCursor?: string | null }).nextCursor).toBeNull()
  })

  it('filters by validation errors and observed date range', async () => {
    const invalidRunId = (await startCrawlRun(app, scraper)).crawlRunId
    await submitBatch(app, scraper, invalidRunId, {
      contractVersion: '1.0',
      batchId: `ops-invalid-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: batchAllInvalidFixture.records
    })

    const withErrors = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?crawlRunId=${invalidRunId}&status=INVALID&hasValidationErrors=true`,
      headers: opsAuth
    })
    const withErrorsBody = expectSuccessEnvelope(withErrors, 200)
    const withErrorsData = withErrorsBody.data as {
      items: Array<{ status: string; errorCount: number }>
      total: number
    }
    expect(withErrorsData.total).toBe(2)
    expect(withErrorsData.items).toHaveLength(2)
    expect(
      withErrorsData.items.every(
        (row) => row.status === 'INVALID' && row.errorCount > 0
      )
    ).toBe(true)

    const withoutErrors = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?crawlRunId=${invalidRunId}&hasValidationErrors=false`,
      headers: opsAuth
    })
    const withoutErrorsBody = expectSuccessEnvelope(withoutErrors, 200)
    expect(withoutErrorsBody.data).toMatchObject({ items: [], total: 0 })

    const observedAt = '2026-08-15T08:31:00.000Z'
    const sourceRecordId = `BN-OPS-DATE-${randomUUID().slice(0, 8)}`
    const dateRunId = (await startCrawlRun(app, scraper)).crawlRunId
    await submitBatch(app, scraper, dateRunId, {
      contractVersion: '1.0',
      batchId: `ops-date-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId,
          observedAt
        }
      ]
    })

    const inRange = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?crawlRunId=${dateRunId}&observedAfter=2026-08-15T08:30:00.000Z&observedBefore=2026-08-15T08:32:00.000Z`,
      headers: opsAuth
    })
    const inRangeBody = expectSuccessEnvelope(inRange, 200)
    const inRangeData = inRangeBody.data as {
      items: Array<{ recordKey: string }>
      total: number
    }
    expect(inRangeData.total).toBe(1)
    expect(inRangeData.items[0]?.recordKey).toBe(`BAANKNET:${sourceRecordId}`)

    const outOfRange = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates?crawlRunId=${dateRunId}&observedAfter=2099-01-01T00:00:00.000Z`,
      headers: opsAuth
    })
    const outOfRangeBody = expectSuccessEnvelope(outOfRange, 200)
    expect(outOfRangeBody.data).toMatchObject({ items: [], total: 0 })
  })

  it('returns document summary with count and types on detail', async () => {
    const sourceRecordId = `BN-OPS-DOCS-${randomUUID().slice(0, 8)}`
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: `ops-docs-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId,
          documents: [
            { type: 'NOTICE', storageKey: 'secret/path/notice.pdf' },
            { documentType: 'PHOTO', url: 'https://example.invalid/photo.jpg' },
            { type: 'NOTICE' }
          ]
        }
      ]
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { recordKey: `BAANKNET:${sourceRecordId}` },
      orderBy: { createdAt: 'desc' }
    })
    const storedNormalized = candidate.normalizedData as {
      documents?: Array<{ type?: string; documentType?: string }>
    }
    expect(Array.isArray(storedNormalized.documents)).toBe(true)
    expect(storedNormalized.documents).toHaveLength(3)

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates/${candidate.id}`,
      headers: opsAuth
    })
    const detailBody = expectSuccessEnvelope(detail, 200)
    const detailData = detailBody.data as {
      candidate: {
        documentSummary: { count: number; types: string[] }
        normalized: { documents?: { count: number; types: string[] } }
      }
    }

    expect(detailData.candidate.documentSummary).toEqual({
      count: 3,
      types: ['NOTICE', 'PHOTO']
    })
    expect(detailData.candidate.normalized).toMatchObject({
      documents: { count: 3, types: ['NOTICE', 'PHOTO'] }
    })
    expect(JSON.stringify(detailData.candidate.normalized)).not.toContain(
      'storageKey'
    )
  })

  it('returns no catalogue linkage on first observation before approval', async () => {
    const sourceRecordId = `BN-OPS-MATCH-${randomUUID().slice(0, 8)}`

    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: `ops-match-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId,
          property: {
            ...batchSingleFixture.records[0].property,
            propertyType: 'OTHER',
            address: {
              ...batchSingleFixture.records[0].property.address,
              line1: 'source address',
              city: 'Bengaluru',
              state: 'KA'
            }
          }
        }
      ]
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { recordKey: `BAANKNET:${sourceRecordId}` },
      orderBy: { createdAt: 'desc' }
    })
    expect(candidate.linkedSourceListingId).toBeNull()
    expect(candidate.linkedPropertyId).toBeNull()

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates/${candidate.id}`,
      headers: opsAuth
    })
    const detailBody = expectSuccessEnvelope(detail, 200)
    const detailData = detailBody.data as {
      linkage: { linkage: string }
      observation: { resolution: string | null }
      existingCatalogue: {
        sourceListing: { id: string } | null
        property: { id: string } | null
      }
      possibleMatches: unknown[]
    }

    expect(detailData.linkage.linkage).toBe('NO_MATCH')
    expect(detailData.observation.resolution).toBe('NEW_UNLINKED')
    expect(detailData.existingCatalogue.sourceListing).toBeNull()
    expect(detailData.existingCatalogue.property).toBeNull()
    expect(Array.isArray(detailData.possibleMatches)).toBe(true)
  })

  it('returns 404 for unknown candidate detail', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates/${randomUUID()}`,
      headers: opsAuth
    })
    expectErrorEnvelope(response, 404, 'CANDIDATE_NOT_FOUND')
  })
})
