import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { computePropertyFingerprint } from '../../src/modules/catalogue/propertyFingerprint.service'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  createTestProperty,
  createTestSourceListing,
  getBaanknetSourceId
} from '../helpers/cataloguePersistence'
import { expectSuccessEnvelope } from '../helpers/envelope'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import { getAdminUserId } from '../helpers/testDatabase'

function readFixture(name: string) {
  return JSON.parse(
    readFileSync(
      path.join(process.cwd(), 'contracts/ingestion/v1/fixtures', name),
      'utf8'
    )
  )
}

const runStartFixture = readFixture('run-start.valid-targeted.json')
const batchSingleFixture = readFixture('batch.valid-single-record.json')

/**
 * Listings with the same written address are grouped automatically, unless their
 * details contradict each other (here: a different borrower).
 */
describe('cross-source grouping with contradicting details', () => {
  let app!: TestApp
  let scraper!: RegisteredScraper
  let sourceId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    sourceId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, sourceId)
  })

  afterAll(async () => {
    await app.close()
  })

  async function ingest(
    line1: string,
    borrowerName?: string,
    sourceRecordId = `BN-XS-${randomUUID().slice(0, 8)}`
  ) {
    const base = batchSingleFixture.records[0]
    const auth = bearerHeader(
      scraper.credential.keyId,
      scraper.credential.secret
    )
    const run = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: '/api/v1/ingestion/runs',
        headers: { ...auth, 'idempotency-key': randomUUID() },
        payload: { ...runStartFixture, clientRunId: randomUUID() }
      }),
      201
    ).data as { crawlRunId: string }
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/runs/${run.crawlRunId}/batches`,
        headers: { ...auth, 'idempotency-key': randomUUID() },
        payload: {
          ...batchSingleFixture,
          batchId: `batch-xs-${randomUUID().slice(0, 8)}`,
          records: [
            {
              ...base,
              recordKey: `BAANKNET:${sourceRecordId}`,
              sourceRecordId,
              property: {
                ...base.property,
                borrowerName,
                address: { ...base.property.address, line1 }
              }
            }
          ]
        }
      }),
      201
    )
    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, queueDisposition: 'QUEUE' }
    })
    return app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })
  }

  const uniqueLine = () => `Plot 12, Layout ${randomUUID().slice(0, 8)}`

  it('keeps listings with different borrowers in separate cases', async () => {
    const line1 = uniqueLine()
    const first = await ingest(line1, 'Ramesh Kumar Shah')
    const second = await ingest(line1, 'Sunita Devi Patil')

    expect(second.id).not.toBe(first.id)
    expect(second.caseType).toBe('CREATE')
    expect(second.canonicalPropertyId).toBeNull()

    const audit = await app.prisma.auditEvent.findFirstOrThrow({
      where: { targetId: second.id, action: 'REVIEW_CASE_MATCH_BLOCKED' }
    })
    expect(audit.afterData).toMatchObject({
      otherReviewCaseId: first.id,
      blockedBy: ['different borrower']
    })
  })

  it('still groups the same borrower written differently', async () => {
    const line1 = uniqueLine()
    const first = await ingest(line1, 'Shri Ramesh Kumar Shah')
    const second = await ingest(line1, 'RAMESH KUMAR SHAH')
    expect(second.id).toBe(first.id)
  })

  it('still groups when a borrower is missing on one side', async () => {
    const line1 = uniqueLine()
    const first = await ingest(line1, 'Ramesh Kumar Shah')
    const second = await ingest(line1)
    expect(second.id).toBe(first.id)
  })

  describe('against a catalogue property', () => {
    async function catalogueProperty(addressLine: string) {
      return createTestProperty(app.prisma, await getAdminUserId(app.prisma), {
        status: 'ACTIVE',
        propertyTypeCode: 'OTHER',
        addressLine,
        city: 'Bengaluru',
        stateCode: 'Karnataka',
        postalCode: null,
        countryCode: 'IN',
        borrowerName: 'ABC Traders Private Limited',
        propertyFingerprint: computePropertyFingerprint({
          propertyType: 'OTHER',
          address: {
            line1: addressLine,
            city: 'Bengaluru',
            state: 'Karnataka',
            country: 'IN'
          }
        })
      })
    }

    it('enriches the property when the borrower matches', async () => {
      const line1 = uniqueLine()
      const property = await catalogueProperty(line1)
      const reviewCase = await ingest(line1, 'M/s ABC Traders Pvt. Ltd.')
      expect(reviewCase.caseType).toBe('CROSS_SOURCE_ENRICHMENT')
      expect(reviewCase.canonicalPropertyId).toBe(property.id)
    })

    it('does not flag an update as a duplicate of its own property', async () => {
      const line1 = `Plot ${10_000 + Math.floor(Math.random() * 89_999)}, Ring Road`
      const property = await catalogueProperty(line1)
      const sourceRecordId = `BN-XS-${randomUUID().slice(0, 8)}`
      await createTestSourceListing(
        app.prisma,
        {
          adminId: await getAdminUserId(app.prisma),
          propertyId: property.id,
          sourceId,
          sourceRecordId
        },
        { identityHash: 'c'.repeat(64), contentHash: 'd'.repeat(64) }
      )
      const reviewCase = await ingest(
        line1,
        'ABC Traders Private Limited',
        sourceRecordId
      )
      expect(reviewCase.canonicalPropertyId).toBe(property.id)
      expect(reviewCase.hasPossibleDuplicate).toBe(false)
    })

    it('opens a new case when the borrower contradicts the property', async () => {
      const line1 = uniqueLine()
      const property = await catalogueProperty(line1)
      const reviewCase = await ingest(line1, 'XYZ Builders Private Limited')
      expect(reviewCase.caseType).toBe('CREATE')
      expect(reviewCase.canonicalPropertyId).toBeNull()

      const audit = await app.prisma.auditEvent.findFirstOrThrow({
        where: {
          targetId: reviewCase.id,
          action: 'REVIEW_CASE_MATCH_BLOCKED'
        }
      })
      expect(audit.afterData).toMatchObject({ otherPropertyId: property.id })
    })
  })
})
