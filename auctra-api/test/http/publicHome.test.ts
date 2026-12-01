import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  getBaanknetSourceId,
  seedPublishableProperty
} from '../helpers/cataloguePersistence'
import type { PublicHomeOut } from '../../src/interfaces/publicHome.interface'
import { getIstMonthRange } from '../../src/modules/discovery/publicHome.service'

describe('GET /api/v1/public/home', () => {
  let app!: TestApp
  let adminId!: string
  let sourceId!: string

  const createdLocationIds: string[] = []
  const createdPropertyIds: string[] = []
  let testCityId!: string
  const testCitySlug = `test-city-${Date.now()}`
  const testStateSlug = `test-state-${Date.now()}`

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    sourceId = await getBaanknetSourceId(app.prisma)

    // Create a test state and test city
    const state = await app.prisma.location.create({
      data: {
        name: 'Karnataka State',
        slug: testStateSlug,
        type: 'STATE',
        stateCode: 'KA',
        isActive: true
      }
    })
    createdLocationIds.push(state.id)

    const city = await app.prisma.location.create({
      data: {
        name: 'Bengaluru Test',
        slug: testCitySlug,
        type: 'CITY',
        parentId: state.id,
        isActive: true
      }
    })
    testCityId = city.id
    createdLocationIds.push(city.id)

    // Seed an active property in the test city
    const seeded = await seedPublishableProperty(app.prisma, adminId, {
      sourceId,
      propertyStatus: 'ACTIVE',
      city: 'Bengaluru Test',
      stateCode: 'KA'
    })
    createdPropertyIds.push(seeded.property.id)

    // Link property to test city and set publishedAt to now
    await app.prisma.property.update({
      where: { id: seeded.property.id },
      data: {
        locationId: testCityId,
        publishedAt: new Date()
      }
    })

    // Create an upcoming auction for this month in IST
    const { nextMonthStartUtc } = getIstMonthRange()
    const upcomingDate = new Date(
      Date.now() +
        Math.min(
          24 * 60 * 60 * 1000,
          (nextMonthStartUtc.getTime() - Date.now()) / 2
        )
    )
    const upcomingEndDate = new Date(
      upcomingDate.getTime() + 2 * 60 * 60 * 1000
    )

    await app.prisma.auction.updateMany({
      where: { propertyId: seeded.property.id },
      data: {
        auctionStartsAt: upcomingDate,
        auctionEndsAt: upcomingEndDate
      }
    })
  })

  afterAll(async () => {
    if (createdPropertyIds.length > 0) {
      await app.prisma.propertyDocument.deleteMany({
        where: { propertyId: { in: createdPropertyIds } }
      })
      await app.prisma.auction.deleteMany({
        where: { propertyId: { in: createdPropertyIds } }
      })
      await app.prisma.sourceListing.deleteMany({
        where: { propertyId: { in: createdPropertyIds } }
      })
      await app.prisma.property.deleteMany({
        where: { id: { in: createdPropertyIds } }
      })
    }
    if (createdLocationIds.length > 0) {
      await app.prisma.location.deleteMany({
        where: { id: { in: createdLocationIds } }
      })
    }
    await app.close()
  })

  it('calculates IST month range correctly', () => {
    const fixedDate = new Date('2026-11-18T10:00:00.000Z')
    const range = getIstMonthRange(fixedDate)
    expect(range.monthStr).toBe('2026-11')
    expect(range.nextMonthStartUtc.toISOString()).toBe(
      '2026-11-30T18:30:00.000Z'
    )
  })

  it('returns All India data and 60-second cache header by default', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/home'
    })

    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('public, max-age=60')
    expectSuccessEnvelope(res, 200)

    const body = res.json() as { data: PublicHomeOut }
    expect(body.data.location).toEqual({
      slug: 'all-india',
      name: 'All India'
    })
    expect(body.data.highlights.newInMarket.periodDays).toBe(2)
    expect(body.data.highlights.newInMarket.count).toBeGreaterThanOrEqual(1)
    expect(body.data.highlights.auctionCalendar.month).toMatch(/^\d{4}-\d{2}$/)
    expect(body.data.highlights.auctionCalendar.count).toBeGreaterThanOrEqual(1)
  })

  it('returns city-scoped counts when location slug is provided', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/public/home?location=${testCitySlug}`
    })

    expectSuccessEnvelope(res, 200)

    const body = res.json() as { data: PublicHomeOut }
    expect(body.data.location.slug).toBe(testCitySlug)
    expect(body.data.location.name).toBe('Bengaluru Test')
    expect(body.data.highlights.newInMarket.count).toBe(1)
    expect(body.data.highlights.auctionCalendar.count).toBe(1)
    expect(body.data.auctions.total).toBe(1)
    expect(body.data.auctions.items).toHaveLength(1)
    expect(body.data.auctions.items[0]?.auction?.status).toBe('UPCOMING')
    expect(body.data.auctions.nextCursor).toBeNull()
  })

  it('rejects a state slug because only cities are selectable', async () => {
    for (const url of [
      `/api/v1/public/home?location=${testStateSlug}`,
      `/api/v1/public/properties?location=${testStateSlug}`
    ]) {
      expectErrorEnvelope(
        await app.inject({ method: 'GET', url }),
        404,
        'LOCATION_NOT_FOUND'
      )
    }
  })

  it('resolves a city slug written with spaces or capitals', async () => {
    const spaced = testCitySlug.replace(/-/g, ' ').toUpperCase()
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/public/home?location=${encodeURIComponent(spaced)}`
    })
    expectSuccessEnvelope(res, 200)
    expect((res.json() as { data: PublicHomeOut }).data.location.slug).toBe(
      testCitySlug
    )
  })

  it('returns 404 LOCATION_NOT_FOUND for unknown location', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/home?location=non-existent-city-slug'
    })

    expectErrorEnvelope(res, 404, 'LOCATION_NOT_FOUND')
  })

  it('card counts match the lists the cards open', async () => {
    const ended = await seedPublishableProperty(app.prisma, adminId, {
      sourceId,
      propertyStatus: 'ACTIVE',
      city: 'Bengaluru Test',
      stateCode: 'KA'
    })
    createdPropertyIds.push(ended.property.id)
    await app.prisma.property.update({
      where: { id: ended.property.id },
      data: { locationId: testCityId, publishedAt: new Date() }
    })
    const endedAt = new Date(Date.now() - 60 * 60 * 1000)
    await app.prisma.auction.updateMany({
      where: { propertyId: ended.property.id },
      data: {
        auctionStartsAt: new Date(endedAt.getTime() - 60 * 60 * 1000),
        auctionEndsAt: endedAt
      }
    })

    const home = (
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/home?location=${testCitySlug}`
      })
    ).json() as { data: PublicHomeOut }
    const listTotal = async (query: string) =>
      (
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1/public/properties?location=${testCitySlug}&${query}`
          })
        ).json() as { data: { total: number } }
      ).data.total

    const { monthStr } = getIstMonthRange()
    expect(home.data.highlights.newInMarket.count).toBe(2)
    expect(home.data.highlights.auctionCalendar.count).toBe(1)
    expect(await listTotal('listedWithinDays=2')).toBe(
      home.data.highlights.newInMarket.count
    )
    expect(await listTotal(`auctionMonth=${monthStr}`)).toBe(
      home.data.highlights.auctionCalendar.count
    )
    expect(home.data.auctions.total).toBe(2)
    expect(await listTotal('limit=12')).toBe(home.data.auctions.total)
    expect(home.data.auctions.items.map((item) => item.publicId)).toEqual(
      (
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1/public/properties?location=${testCitySlug}&limit=12`
          })
        ).json() as { data: { items: { publicId: string }[] } }
      ).data.items.map((item) => item.publicId)
    )
  })

  it('returns 400 VALIDATION_ERROR for unrecognized query parameters', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/home?invalidParam=123'
    })

    expectErrorEnvelope(res, 400, 'VALIDATION_ERROR')
  })
})
