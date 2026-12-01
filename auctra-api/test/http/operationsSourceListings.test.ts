import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsAdminHeader } from '../helpers/authSession'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  getBaanknetSourceId,
  seedScopedActiveListing
} from '../helpers/cataloguePersistence'

describe('operations source listings', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string
  let adminAuth!: Record<string, string>
  let baanknetId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    adminAuth = await loginAsAdminHeader(app)
    baanknetId = await getBaanknetSourceId(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  it('lists STALE_CANDIDATE source listings by default', async () => {
    const stale = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `STALE-LIST-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })
    const active = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `ACTIVE-LIST-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })

    await app.prisma.sourceListing.update({
      where: { id: stale.listing.id },
      data: {
        status: 'STALE_CANDIDATE'
      }
    })

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/sourceListings',
      headers: adminAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      items: Array<{
        sourceListingId: string
        status: string
        staleSinceRunId: string | null
        property: { city: string; propertyId: string }
      }>
    }

    expect(
      data.items.some((item) => item.sourceListingId === stale.listing.id)
    ).toBe(true)
    expect(
      data.items.some((item) => item.sourceListingId === active.listing.id)
    ).toBe(false)

    const row = data.items.find(
      (item) => item.sourceListingId === stale.listing.id
    )
    expect(row).toMatchObject({
      status: 'STALE_CANDIDATE',
      staleSinceRunId: null,
      property: {
        propertyId: stale.property.id,
        city: 'Bengaluru'
      }
    })
  })

  it('filters stale listings by city and source code', async () => {
    const bengaluru = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `STALE-BLR-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })
    const mumbai = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `STALE-MUM-${randomUUID().slice(0, 8)}`,
      city: 'Mumbai',
      bankName: 'Union Bank'
    })

    await app.prisma.sourceListing.updateMany({
      where: { id: { in: [bengaluru.listing.id, mumbai.listing.id] } },
      data: { status: 'STALE_CANDIDATE' }
    })

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/sourceListings?city=Bengaluru&sourceId=${baanknetId}`,
      headers: adminAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      items: Array<{ sourceListingId: string; property: { city: string } }>
    }

    expect(
      data.items.some((item) => item.sourceListingId === bengaluru.listing.id)
    ).toBe(true)
    expect(
      data.items.some((item) => item.sourceListingId === mumbai.listing.id)
    ).toBe(false)
    expect(
      data.items.every(
        (item) => item.property.city.toLowerCase() === 'bengaluru'
      )
    ).toBe(true)
  })

  it('returns 401 without authentication', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/sourceListings'
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('excludes archived listings from the default stale list', async () => {
    const listing = await seedScopedActiveListing(app.prisma, adminId, {
      sourceId: baanknetId,
      sourceRecordId: `STALE-ARCH-${randomUUID().slice(0, 8)}`,
      city: 'Bengaluru',
      bankName: 'Union Bank'
    })

    await app.prisma.sourceListing.update({
      where: { id: listing.listing.id },
      data: {
        status: 'ARCHIVED',
        archivedAt: new Date(),
        archiveReason: 'Confirmed removed'
      }
    })

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/sourceListings',
      headers: adminAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as { items: Array<{ sourceListingId: string }> }

    expect(
      data.items.some((item) => item.sourceListingId === listing.listing.id)
    ).toBe(false)
  })
})
