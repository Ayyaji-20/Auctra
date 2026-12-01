import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  createUserWithPassword,
  deleteTestUser,
  loginHeaders
} from '../helpers/authSession'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  getBaanknetSourceId,
  seedPublishableProperty
} from '../helpers/cataloguePersistence'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { getAdminUserId, testEmail } from '../helpers/testDatabase'
import type {
  WatchlistSelectionOut,
  WatchListOut
} from '../../src/interfaces/watchlist.interface'

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

describe('me watchlist APIs', () => {
  let app!: TestApp
  let adminId!: string
  let sourceId!: string
  const createdUserIds: string[] = []
  const createdPropertyIds: string[] = []

  async function createCustomerAuth(tag: string) {
    const email = testEmail(`watchlist-${tag}-${randomUUID().slice(0, 8)}`)
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: `Watchlist ${tag}`,
      userType: 'CUSTOMER',
      isEmailVerified: true
    })
    createdUserIds.push(user.id)
    const headers = await loginHeaders(app, email)
    return { user, headers }
  }

  async function seedProperty(
    overrides: Partial<Parameters<typeof seedPublishableProperty>[2]> = {}
  ) {
    const seeded = await seedPublishableProperty(app.prisma, adminId, {
      sourceId,
      propertyStatus: 'ACTIVE',
      ...overrides
    } as Parameters<typeof seedPublishableProperty>[2])
    createdPropertyIds.push(seeded.property.id)
    return seeded
  }

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    sourceId = await getBaanknetSourceId(app.prisma)
  })

  afterEach(async () => {
    if (createdUserIds.length > 0) {
      await app.prisma.userPropertySelection.deleteMany({
        where: { userId: { in: createdUserIds } }
      })
      for (const userId of createdUserIds.splice(0)) {
        await deleteTestUser(app.prisma, userId)
      }
    }
    if (createdPropertyIds.length > 0) {
      const ids = createdPropertyIds.splice(0)
      await app.prisma.propertyDocument.deleteMany({
        where: { propertyId: { in: ids } }
      })
      await app.prisma.auction.deleteMany({
        where: { propertyId: { in: ids } }
      })
      await app.prisma.sourceListing.deleteMany({
        where: { propertyId: { in: ids } }
      })
      await app.prisma.property.deleteMany({
        where: { id: { in: ids } }
      })
    }
  })

  afterAll(async () => {
    await app.close()
  })

  it('rejects unauthenticated requests on all watchlist endpoints', async () => {
    const dummyId = randomUUID()

    const getRes = await app.inject({
      method: 'GET',
      url: '/api/v1/me/watchlist'
    })
    expectErrorEnvelope(getRes, 401, 'AUTHENTICATION_REQUIRED')

    const putRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/me/watchlist/${dummyId}`
    })
    expectErrorEnvelope(putRes, 401, 'AUTHENTICATION_REQUIRED')

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/me/watchlist/${dummyId}`
    })
    expectErrorEnvelope(deleteRes, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('rejects invalid UUID params on PUT and DELETE', async () => {
    const { headers } = await createCustomerAuth('invalid-uuid')

    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/me/watchlist/not-a-uuid',
      headers
    })
    const putErr = expectErrorEnvelope(putRes, 400, 'INVALID_REQUEST_BODY')
    expect(putErr.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'propertyPublicId' })
      ])
    )

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/me/watchlist/not-a-uuid',
      headers
    })
    const deleteErr = expectErrorEnvelope(
      deleteRes,
      400,
      'INVALID_REQUEST_BODY'
    )
    expect(deleteErr.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'propertyPublicId' })
      ])
    )
  })

  it('adds an ACTIVE property (201), handles idempotent repeat PUT (200), and handles concurrency', async () => {
    const { user, headers } = await createCustomerAuth('add-idempotent')
    const { property } = await seedProperty({
      title: 'Watchlist Home',
      city: 'Bengaluru',
      reservePrice: '4500000.00'
    })

    const firstRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/me/watchlist/${property.publicId}`,
      headers
    })
    const firstData = expectSuccessEnvelope(firstRes, 201)
      .data as WatchlistSelectionOut

    expect(firstData.id).toMatch(UUID_PATTERN)
    expect(typeof firstData.addedAt).toBe('string')
    expect(Object.keys(firstData).sort()).toEqual(['addedAt', 'id'])

    // Second sequential PUT returns 200 with the exact same selection record
    const secondRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/me/watchlist/${property.publicId}`,
      headers
    })
    const secondData = expectSuccessEnvelope(secondRes, 200)
      .data as WatchlistSelectionOut
    expect(secondData).toEqual(firstData)

    // Concurrent PUT on a second property should create only one row
    const secondProp = await seedProperty({ title: 'Concurrent Home' })
    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'PUT',
        url: `/api/v1/me/watchlist/${secondProp.property.publicId}`,
        headers
      }),
      app.inject({
        method: 'PUT',
        url: `/api/v1/me/watchlist/${secondProp.property.publicId}`,
        headers
      })
    ])

    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 201])
    const d1 = (r1.json() as { data: WatchlistSelectionOut }).data
    const d2 = (r2.json() as { data: WatchlistSelectionOut }).data
    expect(d1.id).toBe(d2.id)

    const count = await app.prisma.userPropertySelection.count({
      where: { userId: user.id, selectionType: 'WATCHLIST' }
    })
    expect(count).toBe(2)
  })

  it('rejects non-existent, DRAFT, and ARCHIVED properties with 404 PROPERTY_NOT_FOUND', async () => {
    const { headers } = await createCustomerAuth('ineligible')

    const missingRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/me/watchlist/${randomUUID()}`,
      headers
    })
    expectErrorEnvelope(missingRes, 404, 'PROPERTY_NOT_FOUND')

    const draftSeed = await seedProperty({ propertyStatus: 'DRAFT' })
    const draftRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/me/watchlist/${draftSeed.property.publicId}`,
      headers
    })
    expectErrorEnvelope(draftRes, 404, 'PROPERTY_NOT_FOUND')

    const archivedSeed = await seedProperty({ propertyStatus: 'ARCHIVED' })
    const archivedRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/me/watchlist/${archivedSeed.property.publicId}`,
      headers
    })
    expectErrorEnvelope(archivedRes, 404, 'PROPERTY_NOT_FOUND')
  })

  it('lists watchlisted properties newest-first with property card details and skips archived ones', async () => {
    const { headers: headersA } = await createCustomerAuth('list-user-a')
    const { headers: headersB } = await createCustomerAuth('list-user-b')

    const emptyRes = await app.inject({
      method: 'GET',
      url: '/api/v1/me/watchlist',
      headers: headersA
    })
    expect(expectSuccessEnvelope(emptyRes, 200).data).toEqual({ items: [] })

    const prop1 = await seedProperty({
      title: 'Older Villa',
      city: 'Pune',
      reservePrice: '2500000.00'
    })
    await app.prisma.auction.update({
      where: { id: prop1.auction.id },
      data: { emdAmount: null, bankName: null }
    })

    const prop2 = await seedProperty({
      title: 'Newer Apartment',
      locality: 'Indiranagar',
      city: 'Bengaluru',
      stateCode: 'KA',
      reservePrice: '5500000.00'
    })
    await app.prisma.property.update({
      where: { id: prop2.property.id },
      data: {
        possessionStatus: 'Physical',
        areaValue: '1150.00',
        areaUnit: 'SQ_FT'
      }
    })
    await app.prisma.auction.update({
      where: { id: prop2.auction.id },
      data: { emdAmount: '550000.00', bankName: 'SBI' }
    })
    const photo = await app.prisma.propertyDocument.create({
      data: {
        propertyId: prop2.property.id,
        sourceListingId: prop2.listing.id,
        documentType: 'PHOTO',
        originalFilename: 'front.jpg',
        mimeType: 'image/jpeg',
        byteSize: 128,
        checksumSha256: 'a'.repeat(64),
        storageBucket: 'auctra-storage',
        storageKey: `test/${prop2.property.id}/front.jpg`,
        reviewStatus: 'APPROVED',
        isPublic: true,
        isPrimary: true,
        createdById: adminId,
        updatedById: adminId
      }
    })
    const prop3 = await seedProperty({
      title: 'Later Archived',
      city: 'Mumbai'
    })
    const otherUserProp = await seedProperty({ title: 'User B Property' })

    const put1 = expectSuccessEnvelope(
      await app.inject({
        method: 'PUT',
        url: `/api/v1/me/watchlist/${prop1.property.publicId}`,
        headers: headersA
      }),
      201
    ).data as WatchlistSelectionOut

    const put2 = expectSuccessEnvelope(
      await app.inject({
        method: 'PUT',
        url: `/api/v1/me/watchlist/${prop2.property.publicId}`,
        headers: headersA
      }),
      201
    ).data as WatchlistSelectionOut

    await app.prisma.userPropertySelection.update({
      where: { id: put1.id },
      data: { addedAt: new Date('2026-11-10T10:00:00.000Z') }
    })
    await app.prisma.userPropertySelection.update({
      where: { id: put2.id },
      data: { addedAt: new Date('2026-11-11T10:00:00.000Z') }
    })

    // Add prop3 then archive it so GET excludes it cleanly
    expectSuccessEnvelope(
      await app.inject({
        method: 'PUT',
        url: `/api/v1/me/watchlist/${prop3.property.publicId}`,
        headers: headersA
      }),
      201
    )
    await app.prisma.property.update({
      where: { id: prop3.property.id },
      data: { status: 'ARCHIVED' }
    })

    // User B watches a different property
    expectSuccessEnvelope(
      await app.inject({
        method: 'PUT',
        url: `/api/v1/me/watchlist/${otherUserProp.property.publicId}`,
        headers: headersB
      }),
      201
    )

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/me/watchlist',
      headers: headersA
    })
    const listData = expectSuccessEnvelope(listRes, 200).data as WatchListOut

    expect(listData.items).toHaveLength(2)
    expect(listData.items[0]).toMatchObject({
      id: put2.id,
      addedAt: '2026-11-11T10:00:00.000Z',
      property: {
        publicId: prop2.property.publicId,
        title: 'Newer Apartment',
        address: {
          locality: 'Indiranagar',
          city: 'Bengaluru',
          stateCode: 'KA'
        },
        reservePrice: '5500000',
        emdAmount: '550000',
        auctionStartsAt: '2026-09-01T10:00:00.000Z',
        bankName: 'SBI',
        possessionStatus: 'Physical',
        area: { value: '1150', unit: 'SQ_FT' },
        thumbnail: {
          publicId: photo.publicId,
          type: 'PHOTO',
          filename: 'front.jpg',
          mimeType: 'image/jpeg',
          byteSize: '128'
        }
      }
    })
    expect(listData.items[0]).not.toHaveProperty('propertyPublicId')
    expect(listData.items[0].property).not.toHaveProperty('currency')
    expect(listData.items[0].property).not.toHaveProperty('propertyType')
    expect(listData.items[0].property).not.toHaveProperty('sourceLabel')
    expect(listData.items[0].property.address).not.toHaveProperty('line1')
    expect(listData.items[1]).toMatchObject({
      id: put1.id,
      addedAt: '2026-11-10T10:00:00.000Z',
      property: {
        publicId: prop1.property.publicId,
        title: 'Older Villa',
        address: {
          locality: null,
          city: 'Pune',
          stateCode: 'KA'
        },
        reservePrice: '2500000',
        emdAmount: null,
        bankName: null,
        possessionStatus: null,
        area: null,
        thumbnail: null
      }
    })
  })

  it('deletes by propertyPublicId (204), rejects missing property (404), preserves property, and isolates users', async () => {
    const { headers: headersA } = await createCustomerAuth('delete-user-a')
    const { headers: headersB } = await createCustomerAuth('delete-user-b')

    const missingDelete = await app.inject({
      method: 'DELETE',
      url: `/api/v1/me/watchlist/${randomUUID()}`,
      headers: headersA
    })
    expectErrorEnvelope(missingDelete, 404, 'PROPERTY_NOT_FOUND')

    const { property } = await seedProperty({ title: 'Delete Target' })

    const created = expectSuccessEnvelope(
      await app.inject({
        method: 'PUT',
        url: `/api/v1/me/watchlist/${property.publicId}`,
        headers: headersA
      }),
      201
    ).data as WatchlistSelectionOut

    // User B cannot delete User A's watchlist selection
    const crossUserDelete = await app.inject({
      method: 'DELETE',
      url: `/api/v1/me/watchlist/${property.publicId}`,
      headers: headersB
    })
    expect(crossUserDelete.statusCode).toBe(204)

    const stillExists = await app.prisma.userPropertySelection.findUnique({
      where: { id: created.id }
    })
    expect(stillExists).not.toBeNull()

    // User A deletes their own selection by propertyPublicId
    const deleteRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/me/watchlist/${property.publicId}`,
      headers: headersA
    })
    expect(deleteRes.statusCode).toBe(204)

    // Selection removed, underlying Property still intact
    expect(
      await app.prisma.userPropertySelection.findUnique({
        where: { id: created.id }
      })
    ).toBeNull()
    expect(
      await app.prisma.property.findUnique({ where: { id: property.id } })
    ).not.toBeNull()

    // Repeated DELETE is idempotent (204)
    const repeatRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/me/watchlist/${property.publicId}`,
      headers: headersA
    })
    expect(repeatRes.statusCode).toBe(204)
  })
})
