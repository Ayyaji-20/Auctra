import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { buildTestApp } from '../helpers/buildTestApp'
import {
  createTestAuction,
  createTestProperty,
  createTestSourceListing,
  getBaanknetSourceId,
  getSecondTestSourceId
} from '../helpers/cataloguePersistence'
import { getAdminUserId } from '../helpers/testDatabase'
import { findPossiblePropertyMatches } from '../../src/modules/catalogue/propertyFingerprint.service'
import { expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsAdminHeader } from '../helpers/authSession'
import { syncCatalogueWorkflow } from '../../src/modules/operations/catalogue/catalogueWorkflowIndex'

describe('Catalogue schema persistence', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  it('defines catalogue models in the Prisma schema', () => {
    const modelNames = Prisma.dmmf.datamodel.models.map((model) => model.name)
    expect(modelNames).toContain('Property')
    expect(modelNames).toContain('SourceListing')
    expect(modelNames).toContain('Auction')
    expect(modelNames).toContain('PropertyDocument')
    expect(modelNames).toContain('ReviewCase')
    expect(modelNames).toContain('AuditEvent')
  })

  it('creates one property with many listings and auctions', async () => {
    const baanknetSourceId = await getBaanknetSourceId(app.prisma)
    const otherSourceId = await getSecondTestSourceId(app.prisma, adminId)
    const property = await createTestProperty(app.prisma, adminId)

    const listingOne = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId: baanknetSourceId,
      sourceRecordId: `BN-${randomUUID().slice(0, 8)}`
    })
    const listingTwo = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId: otherSourceId,
      sourceRecordId: `OT-${randomUUID().slice(0, 8)}`
    })

    const auctionOne = await createTestAuction(app.prisma, {
      propertyId: property.id,
      sourceListingId: listingOne.id
    })
    const auctionTwo = await createTestAuction(app.prisma, {
      propertyId: property.id,
      sourceListingId: listingTwo.id
    })

    expect(listingOne.propertyId).toBe(property.id)
    expect(listingTwo.propertyId).toBe(property.id)
    expect(auctionOne.propertyId).toBe(property.id)
    expect(auctionTwo.propertyId).toBe(property.id)
    expect(property.id).not.toBe(property.publicId)
    expect(auctionOne.id).not.toBe(auctionOne.publicId)
  })

  it('does not store auction money or dates on Property', () => {
    const propertyModel = Prisma.dmmf.datamodel.models.find(
      (model) => model.name === 'Property'
    )
    const fieldNames = propertyModel?.fields.map((field) => field.name) ?? []
    expect(fieldNames).not.toContain('reservePrice')
    expect(fieldNames).not.toContain('auctionStartsAt')
    expect(fieldNames).not.toContain('auctionEndsAt')
  })

  it('prevents orphan auctions and restricts property deletion', async () => {
    const baanknetSourceId = await getBaanknetSourceId(app.prisma)
    const property = await createTestProperty(app.prisma, adminId)
    const listing = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId: baanknetSourceId
    })

    await expect(
      app.prisma.auction.create({
        data: {
          publicId: randomUUID(),
          propertyId: randomUUID(),
          sourceListingId: listing.id,
          reservePrice: '1000.00'
        }
      })
    ).rejects.toMatchObject({ code: 'P2003' })

    await expect(
      app.prisma.property.delete({ where: { id: property.id } })
    ).rejects.toMatchObject({ code: 'P2003' })
  })

  it('enforces unique source listing identity and public ids', async () => {
    const baanknetSourceId = await getBaanknetSourceId(app.prisma)
    const property = await createTestProperty(app.prisma, adminId)
    const sourceRecordId = `BN-DUP-${randomUUID().slice(0, 8)}`

    await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId: baanknetSourceId,
      sourceRecordId
    })

    await expect(
      createTestSourceListing(app.prisma, {
        adminId,
        propertyId: property.id,
        sourceId: baanknetSourceId,
        sourceRecordId
      })
    ).rejects.toMatchObject({ code: 'P2002' })

    await expect(
      app.prisma.property.create({
        data: {
          publicId: property.publicId,
          propertyTypeCode: 'COMMERCIAL',
          addressLine: 'Duplicate public id',
          city: 'Mumbai',
          stateCode: 'MH',
          createdById: adminId,
          updatedById: adminId
        }
      })
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('defaults new properties to DRAFT and stores publish history on the property', async () => {
    const property = await createTestProperty(app.prisma, adminId)
    expect(property.status).toBe('DRAFT')

    const published = await app.prisma.property.update({
      where: { id: property.id },
      data: {
        status: 'ACTIVE',
        publishedAt: new Date('2026-09-01T12:00:00Z'),
        publishedById: adminId,
        publicSnapshotVersion: { increment: 1 }
      }
    })
    expect(published.status).toBe('ACTIVE')
    expect(published.publishedById).toBe(adminId)
  })

  it('matches draft properties by fingerprint and ignores archived ones', async () => {
    const marker = randomUUID().slice(0, 8)
    const address = {
      line1: `${marker} Fingerprint Road`,
      city: 'Bengaluru',
      state: 'KA',
      postalCode: '560001',
      country: 'IN'
    }
    const draft = await createTestProperty(app.prisma, adminId, {
      propertyTypeCode: 'RESIDENTIAL',
      addressLine: address.line1,
      city: address.city,
      stateCode: address.state,
      postalCode: address.postalCode
    })
    const archived = await createTestProperty(app.prisma, adminId, {
      propertyTypeCode: 'RESIDENTIAL',
      addressLine: address.line1,
      city: address.city,
      stateCode: address.state,
      postalCode: address.postalCode,
      status: 'ARCHIVED',
      archivedAt: new Date('2026-09-03T10:00:00Z'),
      archiveReason: 'Retired'
    })

    const matches = await findPossiblePropertyMatches(app.prisma, {
      propertyType: 'RESIDENTIAL',
      address
    })
    expect(matches.map((match) => match.propertyId)).toContain(draft.id)
    expect(matches.map((match) => match.propertyId)).not.toContain(archived.id)
  })

  it('enforces unique document storage location', async () => {
    const property = await createTestProperty(app.prisma, adminId)
    const storage = {
      storageBucket: 'auctra-test',
      storageKey: `docs/${randomUUID()}.pdf`
    }

    await app.prisma.propertyDocument.create({
      data: {
        propertyId: property.id,
        documentType: 'NOTICE',
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        byteSize: 1024n,
        checksumSha256: 'c'.repeat(64),
        ...storage,
        createdById: adminId,
        updatedById: adminId
      }
    })

    await expect(
      app.prisma.propertyDocument.create({
        data: {
          propertyId: property.id,
          documentType: 'NOTICE',
          originalFilename: 'notice-copy.pdf',
          mimeType: 'application/pdf',
          byteSize: 2048n,
          checksumSha256: 'd'.repeat(64),
          ...storage,
          createdById: adminId,
          updatedById: adminId
        }
      })
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('archives property via status without hard delete', async () => {
    const baanknetSourceId = await getBaanknetSourceId(app.prisma)
    const property = await createTestProperty(app.prisma, adminId)
    await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId: baanknetSourceId
    })

    const archived = await app.prisma.property.update({
      where: { id: property.id },
      data: {
        status: 'ARCHIVED',
        archivedAt: new Date('2026-09-03T10:00:00Z'),
        archivedById: adminId,
        archiveReason: 'Operator archive'
      }
    })

    expect(archived.status).toBe('ARCHIVED')
    const persisted = await app.prisma.property.findUniqueOrThrow({
      where: { id: property.id }
    })
    expect(persisted).not.toBeNull()
    expect(persisted.archiveReason).toBe('Operator archive')
  })

  it('reactivates archived listing on identity match without duplicate row', async () => {
    const baanknetSourceId = await getBaanknetSourceId(app.prisma)
    const property = await createTestProperty(app.prisma, adminId)
    const sourceRecordId = `BN-REACT-${randomUUID().slice(0, 8)}`

    const listing = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId: baanknetSourceId,
      sourceRecordId
    })

    await app.prisma.sourceListing.update({
      where: { id: listing.id },
      data: {
        status: 'ARCHIVED',
        archivedAt: new Date('2026-09-03T10:00:00Z'),
        archivedById: adminId,
        archiveReason: 'Stale inventory'
      }
    })

    const existing = await app.prisma.sourceListing.findFirst({
      where: { sourceId: baanknetSourceId, sourceRecordId }
    })

    const reactivated = await app.prisma.sourceListing.update({
      where: { id: existing!.id },
      data: {
        status: 'ACTIVE',
        archivedAt: null,
        archiveReason: null,
        lastSeenAt: new Date('2026-09-04T10:00:00Z')
      }
    })

    const allMatches = await app.prisma.sourceListing.findMany({
      where: { sourceId: baanknetSourceId, sourceRecordId }
    })

    expect(reactivated.status).toBe('ACTIVE')
    expect(allMatches).toHaveLength(1)
  })

  it('persists audit events through the Prisma model', async () => {
    const property = await createTestProperty(app.prisma, adminId)

    const event = await app.prisma.auditEvent.create({
      data: {
        actorType: 'HUMAN',
        actorUserId: adminId,
        action: 'PROPERTY_CREATED',
        targetType: 'property',
        targetId: property.id,
        requestId: randomUUID()
      }
    })

    expect(event.targetId).toBe(property.id)
    expect(event.actorType).toBe('HUMAN')
  })

  it('stores nullable property and auction enrichment columns', async () => {
    const baanknetSourceId = await getBaanknetSourceId(app.prisma)
    const property = await createTestProperty(app.prisma, adminId, {
      locality: 'Bommasandra',
      district: 'Bengaluru Urban',
      subType: 'Flat',
      isCorner: null,
      amenities: ['Reserved Parking'],
      rooms: 2,
      symbolicPossessionOn: new Date('2026-06-18T00:00:00.000Z')
    })
    const listing = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId: baanknetSourceId
    })
    const auction = await createTestAuction(
      app.prisma,
      {
        propertyId: property.id,
        sourceListingId: listing.id
      },
      {
        bankAddress: 'LIC BUILDING...',
        legalAction: 'Under SARFAESI',
        sourceAuctionId: null
      }
    )

    expect(property.locality).toBe('Bommasandra')
    expect(property.isCorner).toBeNull()
    expect(property.amenities).toEqual(['Reserved Parking'])
    expect(auction.bankAddress).toBe('LIC BUILDING...')
    expect(auction.sourceAuctionId).toBeNull()
  })

  it('keeps an ACTIVE property listable during a pending update cycle', async () => {
    const property = await createTestProperty(app.prisma, adminId, {
      status: 'ACTIVE',
      title: `Desk visible ${randomUUID().slice(0, 8)}`
    })
    const group = await app.prisma.userGroup.findFirstOrThrow()
    await app.prisma.reviewCase.create({
      data: {
        reviewSubjectKey: `property:${property.id}:desk`,
        caseType: 'UPDATE',
        status: 'OPEN',
        catalogueActionIntent: 'UPDATE',
        canonicalPropertyId: property.id,
        approvalCycle: 2,
        submittedForApprovalAt: new Date(),
        approvalSteps: {
          create: [
            { cycle: 1, level: 1, groupId: group.id, status: 'APPROVED' },
            { cycle: 2, level: 1, groupId: group.id, status: 'PENDING' }
          ]
        }
      }
    })

    await syncCatalogueWorkflow(app as any, { propertyId: property.id })

    const auth = await loginAsAdminHeader(app)
    const listed = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/properties/workflow?desk=published&q=${encodeURIComponent(property.title!)}`,
        headers: auth
      }),
      200
    ).data as { items: Array<{ propertyPublicId: string | null }> }
    expect(
      listed.items.some((item) => item.propertyPublicId === property.publicId)
    ).toBe(true)
    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/properties/${property.publicId}`,
        headers: auth
      }),
      200
    ).data as { publishingStatus: string }
    expect(detail.publishingStatus).toBe('PUBLISHED')
  })
})
