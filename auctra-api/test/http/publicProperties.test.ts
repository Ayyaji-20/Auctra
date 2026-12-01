import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsGroup } from '../helpers/rbac'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  getBaanknetSourceId,
  seedPublishableProperty
} from '../helpers/cataloguePersistence'
import type { PropertyPublicationOut } from '../../src/interfaces/publication.interface'
import type {
  PublicPropertyDetailOut,
  PublicPropertyListOut
} from '../../src/interfaces/publicProperty.interface'

describe('public properties', () => {
  let app!: TestApp
  let adminId!: string
  let sourceId!: string
  let publisherAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    sourceId = await getBaanknetSourceId(app.prisma)
    publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
  })

  afterAll(async () => {
    await app.close()
  })

  it('lists only published properties and returns approved public assets', async () => {
    const marker = crypto.randomUUID()
    const publishedSeed = await seedPublishableProperty(app.prisma, adminId, {
      sourceId,
      title: `Public home ${marker}`
    })
    const draftSeed = await seedPublishableProperty(app.prisma, adminId, {
      sourceId,
      title: `Draft home ${marker}`
    })
    const photo = await app.prisma.propertyDocument.create({
      data: {
        propertyId: publishedSeed.property.id,
        sourceListingId: publishedSeed.listing.id,
        documentType: 'PHOTO',
        originalFilename: 'front.jpg',
        mimeType: 'image/jpeg',
        byteSize: 128,
        checksumSha256: 'a'.repeat(64),
        storageBucket: 'auctra-storage',
        storageKey: `test/${marker}/front.jpg`,
        reviewStatus: 'APPROVED',
        isPublic: true,
        createdById: adminId,
        updatedById: adminId
      }
    })
    await app.prisma.propertyDocument.create({
      data: {
        propertyId: publishedSeed.property.id,
        sourceListingId: publishedSeed.listing.id,
        documentType: 'NOTICE',
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        byteSize: 256,
        checksumSha256: 'b'.repeat(64),
        storageBucket: 'auctra-storage',
        storageKey: `test/${marker}/notice.pdf`,
        reviewStatus: 'APPROVED',
        isPublic: true,
        createdById: adminId,
        updatedById: adminId
      }
    })
    await app.prisma.propertyDocument.createMany({
      data: [
        {
          propertyId: publishedSeed.property.id,
          documentType: 'PHOTO',
          originalFilename: 'private.jpg',
          mimeType: 'image/jpeg',
          byteSize: 32,
          checksumSha256: 'd'.repeat(64),
          storageBucket: 'auctra-storage',
          storageKey: `test/${marker}/private.jpg`,
          reviewStatus: 'APPROVED',
          isPublic: false,
          createdById: adminId,
          updatedById: adminId
        },
        {
          propertyId: publishedSeed.property.id,
          documentType: 'NOTICE',
          originalFilename: 'rejected.pdf',
          mimeType: 'application/pdf',
          byteSize: 32,
          checksumSha256: 'e'.repeat(64),
          storageBucket: 'auctra-storage',
          storageKey: `test/${marker}/rejected.pdf`,
          reviewStatus: 'REJECTED',
          isPublic: false,
          createdById: adminId,
          updatedById: adminId
        }
      ]
    })

    const publish = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${publishedSeed.property.id}/publication`,
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: {
          action: 'PUBLISH',
          version: publishedSeed.property.version
        }
      }),
      200
    ).data as PropertyPublicationOut

    const list = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties?q=${encodeURIComponent(marker)}`
      }),
      200
    ).data as PublicPropertyListOut
    expect(list.items.map((item) => item.publicId)).toContain(
      publishedSeed.property.publicId
    )
    expect(list.items.map((item) => item.publicId)).not.toContain(
      draftSeed.property.publicId
    )
    const publishedListItem = list.items.find(
      (item) => item.publicId === publishedSeed.property.publicId
    )
    expect(publishedListItem?.thumbnailUrl).toContain('X-Amz-Signature=')

    const detailResponse = await app.inject({
      method: 'GET',
      url: `/api/v1/public/properties/${publishedSeed.property.publicId}`
    })
    const detail = expectSuccessEnvelope(detailResponse, 200)
      .data as PublicPropertyDetailOut
    expect(detail.photos).toHaveLength(1)
    expect(detail.documents).toHaveLength(1)
    expect(JSON.stringify(detail)).not.toContain('private.jpg')
    expect(JSON.stringify(detail)).not.toContain('rejected.pdf')
    expect(detail.documents[0]?.url).toContain('X-Amz-Signature=')
    expect(JSON.stringify(detail)).not.toContain('storageKey')
    expect(JSON.stringify(detail)).not.toContain('storageBucket')

    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties/${draftSeed.property.publicId}`
      }),
      404,
      'PROPERTY_NOT_FOUND'
    )

    await app.inject({
      method: 'POST',
      url: `/api/v1/operations/properties/${publishedSeed.property.id}/publication`,
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload: {
        action: 'UNPUBLISH',
        version: publish.version,
        reasonCode: 'OPERATOR_DECISION'
      }
    })
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties/${publishedSeed.property.publicId}`
      }),
      404,
      'PROPERTY_NOT_FOUND'
    )
  })

  it('publishes an asset only after an authorized document review', async () => {
    const marker = crypto.randomUUID()
    const seeded = await seedPublishableProperty(app.prisma, adminId, {
      sourceId,
      title: `Reviewed asset ${marker}`
    })
    const document = await app.prisma.propertyDocument.create({
      data: {
        propertyId: seeded.property.id,
        documentType: 'NOTICE',
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        byteSize: 64,
        checksumSha256: 'c'.repeat(64),
        storageBucket: 'auctra-storage',
        storageKey: `test/${marker}/reviewed-notice.pdf`,
        createdById: adminId,
        updatedById: adminId
      }
    })
    const review = expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/property-documents/${document.id}/review`,
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { decision: 'APPROVE', version: 1, isPublic: true }
      }),
      200
    ).data as { reviewStatus: string; isPublic: boolean; version: number }
    expect(review).toMatchObject({
      reviewStatus: 'APPROVED',
      isPublic: true,
      version: 2
    })

    await app.inject({
      method: 'POST',
      url: `/api/v1/operations/properties/${seeded.property.id}/publication`,
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload: { action: 'PUBLISH', version: seeded.property.version }
    })
    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties/${seeded.property.publicId}`
      }),
      200
    ).data as PublicPropertyDetailOut
    expect(detail.documents).toHaveLength(1)
    expect(detail.documents[0]?.publicId).toBe(document.publicId)
  })

  it('filters and paginates public search deterministically', async () => {
    const marker = crypto.randomUUID()
    const seeds = await Promise.all([
      seedPublishableProperty(app.prisma, adminId, {
        sourceId,
        title: `Paged ${marker} A`
      }),
      seedPublishableProperty(app.prisma, adminId, {
        sourceId,
        title: `Paged ${marker} B`
      })
    ])
    for (const seeded of seeds) {
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${seeded.property.id}/publication`,
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { action: 'PUBLISH', version: seeded.property.version }
      })
    }

    const firstResponse = await app.inject({
      method: 'GET',
      url: `/api/v1/public/properties?q=${encodeURIComponent(marker)}&stateCode=KA&reservePriceMin=1000000&limit=1`
    })
    const firstBody = expectSuccessEnvelope(firstResponse, 200)
    const first = firstBody.data as PublicPropertyListOut
    expect(first.items).toHaveLength(1)
    expect(first.total).toBe(2)
    expect(firstBody.meta).toHaveProperty('nextCursor')
    expect((firstBody.meta as { limit?: number }).limit).toBe(1)

    const cursor = (firstBody.meta as { nextCursor?: string }).nextCursor
    const second = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties?q=${encodeURIComponent(marker)}&stateCode=KA&reservePriceMin=1000000&limit=1&cursor=${encodeURIComponent(cursor ?? '')}`
      }),
      200
    ).data as PublicPropertyListOut
    expect(second.items).toHaveLength(1)
    expect(second.items[0]?.publicId).not.toBe(first.items[0]?.publicId)

    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/public/properties?reservePriceMin=20&reservePriceMax=10'
      }),
      400,
      'INVALID_QUERY'
    )
  })

  it('returns enrichment on detail only and uses the primary photo as thumbnail', async () => {
    const marker = crypto.randomUUID()
    const seeded = await seedPublishableProperty(app.prisma, adminId, {
      sourceId,
      title: `Enriched home ${marker}`
    })
    await app.prisma.property.update({
      where: { id: seeded.property.id },
      data: {
        locality: 'Bommasandra',
        district: 'Bengaluru Urban',
        subType: 'Flat',
        ownershipType: 'Freehold',
        nearestLandmark: 'Delta Bommasandra Metro Station',
        isCorner: null,
        rooms: 2,
        amenities: ['Reserved Parking', 'Kids Play Area'],
        projectName: 'Garden Residency',
        symbolicPossessionOn: new Date('2026-06-18T00:00:00.000Z'),
        latitude: '12.805252',
        longitude: '77.677005'
      }
    })
    await app.prisma.auction.update({
      where: { id: seeded.auction.id },
      data: {
        bankAddress: 'LIC BUILDING...',
        legalAction: 'Under SARFAESI',
        sourceAuctionId: 'banknet-auction-1'
      }
    })
    const otherPhoto = await app.prisma.propertyDocument.create({
      data: {
        propertyId: seeded.property.id,
        documentType: 'PHOTO',
        originalFilename: 'side.jpg',
        mimeType: 'image/jpeg',
        byteSize: 64,
        checksumSha256: '1'.repeat(64),
        storageBucket: 'auctra-storage',
        storageKey: `test/${marker}/side.jpg`,
        reviewStatus: 'APPROVED',
        isPublic: true,
        isPrimary: false,
        createdById: adminId,
        updatedById: adminId
      }
    })
    const primaryPhoto = await app.prisma.propertyDocument.create({
      data: {
        propertyId: seeded.property.id,
        documentType: 'PHOTO',
        originalFilename: 'front.jpg',
        mimeType: 'image/jpeg',
        byteSize: 96,
        checksumSha256: '2'.repeat(64),
        storageBucket: 'auctra-storage',
        storageKey: `test/${marker}/front.jpg`,
        reviewStatus: 'APPROVED',
        isPublic: true,
        isPrimary: true,
        createdById: adminId,
        updatedById: adminId
      }
    })

    await app.inject({
      method: 'POST',
      url: `/api/v1/operations/properties/${seeded.property.id}/publication`,
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload: { action: 'PUBLISH', version: seeded.property.version }
    })

    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties/${seeded.property.publicId}`
      }),
      200
    ).data as PublicPropertyDetailOut
    expect(detail.subType).toBe('Flat')
    expect(detail.address.locality).toBe('Bommasandra')
    expect(detail.location.district).toBe('Bengaluru Urban')
    expect(detail.location.nearestLandmark).toBe(
      'Delta Bommasandra Metro Station'
    )
    expect(detail.specs.isCorner).toBeNull()
    expect(detail.specs.rooms).toBe(2)
    expect(detail.specs.amenities).toEqual(['Reserved Parking', 'Kids Play Area'])
    expect(detail.symbolicPossessionOn).toBe('2026-06-18')
    expect(detail.auction.bankAddress).toBe('LIC BUILDING...')
    expect(detail.auction.legalAction).toBe('Under SARFAESI')
    expect(JSON.stringify(detail)).not.toContain('sourceAuctionId')
    expect(JSON.stringify(detail)).not.toContain('banknet-auction-1')
    expect(detail.photos.map((photo) => photo.publicId)).toEqual(
      expect.arrayContaining([otherPhoto.publicId, primaryPhoto.publicId])
    )

    const list = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties?q=${encodeURIComponent(marker)}`
      }),
      200
    ).data as PublicPropertyListOut
    const card = list.items.find(
      (item) => item.publicId === seeded.property.publicId
    )
    expect(card).toBeDefined()
    expect(card).not.toHaveProperty('subType')
    expect(card).not.toHaveProperty('amenities')
    expect(card?.thumbnailUrl).toContain('X-Amz-Signature=')
  })
})
