import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  createTestSourceListing,
  getBaanknetSourceId
} from '../helpers/cataloguePersistence'
import { ingestionRecordSchema } from '../../src/modules/ingestion/contracts/v1'
import {
  propertyCreateDataFromRecord,
  auctionCreateDataFromRecord
} from '../../src/modules/catalogue/catalogueMaterialization'
import { persistPropertyDocuments } from '../../src/modules/catalogue/propertyDocument.service'
import { loadFixtureById } from '../unit/ingestion/v1/helpers'

describe('auction enrichment persistence', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>
  beforeAll(async () => {
    app = await buildTestApp()
  })
  afterAll(async () => {
    await app.close()
  })

  it('persists optional fields and merges shared document references without duplicating bytes', async () => {
    const adminId = await getAdminUserId(app.prisma)
    const sourceId = await getBaanknetSourceId(app.prisma)
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-auction-enrichment')
    )
    const property = await app.prisma.property.create({
      data: propertyCreateDataFromRecord(record, adminId)
    })
    const listing = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId
    })
    const auction = await app.prisma.auction.create({
      data: auctionCreateDataFromRecord(record, property.id, listing.id)
    })
    expect(property.isLoanAvailable).toBe(false)
    expect(auction.incrementPrice?.toString()).toBe('10000')
    expect(auction.generalOfficerName).toBe('General officer example')
    expect(auction.extensionDurationMinutes).toBe(10)
    const document = {
      documentType: 'NOTICE',
      originalFilename: 'notice.pdf',
      mimeType: 'application/pdf',
      checksumSha256: 'c'.repeat(64),
      storageBucket: 'test-bucket',
      storageKey: `notice/${randomUUID()}.pdf`,
      byteSize: 123
    }
    await persistPropertyDocuments(app.prisma, {
      propertyId: property.id,
      actorUserId: adminId,
      documents: [
        {
          ...document,
          sourceReferences: [
            {
              subjectScope: 'PROPERTY',
              sourceDocumentId: 'property-doc',
              sourceUrl: 'https://example.invalid/property.pdf'
            }
          ]
        }
      ]
    })
    await persistPropertyDocuments(app.prisma, {
      propertyId: property.id,
      actorUserId: adminId,
      documents: [
        {
          ...document,
          sourceReferences: [
            {
              subjectScope: 'AUCTION',
              sourceDocumentId: 'auction-doc',
              sourceAuctionId: '368955',
              sourceUrl: 'https://example.invalid/auction.pdf'
            }
          ]
        }
      ]
    })
    const documents = await app.prisma.propertyDocument.findMany({
      where: { propertyId: property.id }
    })
    expect(documents).toHaveLength(1)
    expect(documents[0]?.sourceReferences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ subjectScope: 'PROPERTY' }),
        expect.objectContaining({
          subjectScope: 'AUCTION',
          sourceAuctionId: '368955'
        })
      ])
    )
  })
})
