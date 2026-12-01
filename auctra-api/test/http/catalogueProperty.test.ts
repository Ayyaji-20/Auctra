import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  createTestAuction,
  createTestProperty,
  createTestSourceListing,
  getBaanknetSourceId
} from '../helpers/cataloguePersistence'
import { expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsGroup } from '../helpers/rbac'
import { getAdminUserId } from '../helpers/testDatabase'

describe('GET /operations/properties/:publicId', () => {
  let app!: TestApp
  let adminAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsGroup(app, 'SUPER_ADMIN')
  })

  afterAll(async () => {
    await app.close()
  })

  it('returns full property and auction details in the case-page shape', async () => {
    const adminId = await getAdminUserId(app.prisma)
    const property = await createTestProperty(app.prisma, adminId, {
      status: 'ACTIVE',
      locality: 'Indiranagar',
      district: 'Bengaluru Urban',
      subType: 'Apartment',
      titleDeedType: 'Sale deed',
      ownershipType: 'Freehold',
      builtUpAreaValue: '1350.00',
      builtUpAreaUnit: 'SQ_FT',
      floor: '3',
      rooms: 3,
      amenities: ['Lift', 'Power backup'],
      symbolicPossessionOn: new Date('2026-05-01T00:00:00Z')
    })
    const listing = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId: await getBaanknetSourceId(app.prisma),
      sourceRecordId: `BN-CP-${randomUUID().slice(0, 8)}`
    })
    await createTestAuction(
      app.prisma,
      { propertyId: property.id, sourceListingId: listing.id },
      {
        bankName: 'State Bank of India',
        branchIfsc: 'SBIN0001234',
        contactName: 'R. Rao',
        emdDeadlineAt: new Date('2026-08-30T12:00:00Z')
      }
    )

    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/properties/${property.publicId}`,
        headers: adminAuth
      }),
      200
    ).data as {
      details: Record<string, unknown>
      linkedAuctions: Array<{ details: Record<string, unknown> }>
    }

    expect(detail.details).toMatchObject({
      subType: 'Apartment',
      titleDeedType: 'Sale deed',
      ownershipType: 'Freehold',
      address: {
        locality: 'Indiranagar',
        district: 'Bengaluru Urban',
        postalCode: '560001'
      },
      builtUpArea: { value: '1350', unit: 'SQ_FT' },
      floor: '3',
      rooms: 3,
      amenities: ['Lift', 'Power backup'],
      symbolicPossessionOn: '2026-05-01'
    })
    expect(detail.linkedAuctions).toHaveLength(1)
    expect(detail.linkedAuctions[0]!.details).toMatchObject({
      bankName: 'State Bank of India',
      branchIfsc: 'SBIN0001234',
      contactName: 'R. Rao',
      emdDeadlineAt: '2026-08-30T12:00:00.000Z',
      reservePrice: { amount: '1500000', currency: 'INR' }
    })
  })
})
