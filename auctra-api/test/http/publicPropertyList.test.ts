import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsGroup } from '../helpers/rbac'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  getBaanknetSourceId,
  seedPublishableProperty
} from '../helpers/cataloguePersistence'
import { resetAuthRateLimits } from '../../src/lib/rateLimit'
import { env } from '../../src/config/env'
import type { PublicPropertyListOut } from '../../src/interfaces/publicProperty.interface'
import { LISTING_FIELD_MAX } from '../../src/modules/catalogue/listingFieldLimits'

describe('public property list', () => {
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

  async function publish(
    overrides: Omit<Parameters<typeof seedPublishableProperty>[2], 'sourceId'>
  ) {
    const seeded = await seedPublishableProperty(app.prisma, adminId, {
      sourceId,
      ...overrides
    })
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${seeded.property.id}/publication`,
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { action: 'PUBLISH', version: seeded.property.version }
      }),
      200
    )
    return seeded
  }

  async function list(query: string) {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/public/properties${query}`
    })
    const body = expectSuccessEnvelope(response, 200)
    return {
      body,
      items: (body.data as PublicPropertyListOut).items
    }
  }

  it('filters by text query, location, type, price and auction date', async () => {
    const marker = crypto.randomUUID()
    const city = `City${marker.slice(0, 8)}`
    const locality = `Loc${marker.slice(0, 8)}`
    const stateCode = `S${marker.slice(0, 8).toUpperCase()}`.slice(0, 10)
    const matchToken = `matchplot${marker.slice(0, 8)}`
    const match = await publish({
      title: matchToken,
      city,
      locality,
      stateCode,
      propertyTypeCode: 'COMMERCIAL',
      reservePrice: '2500000.00',
      auctionStartsAt: new Date('2026-11-01T10:00:00.000Z')
    })
    const other = await publish({
      title: `otherhouse${marker.slice(0, 8)}`,
      city,
      locality: 'Whitefield',
      stateCode: 'KA',
      propertyTypeCode: 'RESIDENTIAL',
      reservePrice: '800000.00',
      auctionStartsAt: new Date('2026-01-15T10:00:00.000Z')
    })

    const byQuery = await list(`?q=${encodeURIComponent(matchToken)}`)
    expect(byQuery.items.map((item) => item.publicId)).toEqual([
      match.property.publicId
    ])

    const byCity = await list(`?city=${encodeURIComponent(city)}`)
    expect(byCity.items.map((item) => item.publicId).sort()).toEqual(
      [match.property.publicId, other.property.publicId].sort()
    )

    const byLocality = await list(`?locality=${encodeURIComponent(locality)}`)
    expect(byLocality.items.map((item) => item.publicId)).toEqual([
      match.property.publicId
    ])

    const byState = await list(`?stateCode=${encodeURIComponent(stateCode)}`)
    expect(byState.items.map((item) => item.publicId)).toEqual([
      match.property.publicId
    ])

    const byType = await list(
      `?city=${encodeURIComponent(city)}&propertyType=COMMERCIAL`
    )
    expect(byType.items.map((item) => item.publicId)).toEqual([
      match.property.publicId
    ])

    const byPrice = await list(
      `?city=${encodeURIComponent(city)}&reservePriceMin=2000000&reservePriceMax=3000000`
    )
    expect(byPrice.items.map((item) => item.publicId)).toEqual([
      match.property.publicId
    ])

    const byDate = await list(
      `?city=${encodeURIComponent(city)}&auctionStartsAfter=2026-10-01T00:00:00.000Z&auctionStartsBefore=2026-12-01T00:00:00.000Z`
    )
    expect(byDate.items.map((item) => item.publicId)).toEqual([
      match.property.publicId
    ])
  })

  it('applies combined filters and upcomingOnly', async () => {
    const marker = crypto.randomUUID()
    const city = `Combo${marker.slice(0, 8)}`
    const upcoming = await publish({
      title: `${marker} upcoming`,
      city,
      propertyTypeCode: 'INDUSTRIAL',
      reservePrice: '4000000.00',
      auctionStartsAt: new Date('2099-01-15T10:00:00.000Z')
    })
    const past = await publish({
      title: `${marker} past`,
      city,
      propertyTypeCode: 'INDUSTRIAL',
      reservePrice: '4000000.00',
      auctionStartsAt: new Date('2026-02-01T10:00:00.000Z')
    })
    const cheap = await publish({
      title: `${marker} cheap`,
      city,
      propertyTypeCode: 'RESIDENTIAL',
      reservePrice: '500000.00',
      auctionStartsAt: new Date('2099-01-15T10:00:00.000Z')
    })

    const combined = await list(
      `?city=${encodeURIComponent(city)}&propertyType=INDUSTRIAL&reservePriceMin=3000000`
    )
    expect(combined.items.map((item) => item.publicId).sort()).toEqual(
      [upcoming.property.publicId, past.property.publicId].sort()
    )

    const upcomingOnly = await list(
      `?q=${encodeURIComponent(marker)}&upcomingOnly=true`
    )
    expect(upcomingOnly.items.map((item) => item.publicId).sort()).toEqual(
      [upcoming.property.publicId, cheap.property.publicId].sort()
    )
  })

  it('paginates stably with no duplicates or skips', async () => {
    const marker = crypto.randomUUID()
    const city = `Page${marker.slice(0, 8)}`
    const first = await publish({
      title: `${marker} first`,
      city,
      auctionStartsAt: new Date('2026-08-01T10:00:00.000Z')
    })
    const second = await publish({
      title: `${marker} second`,
      city,
      auctionStartsAt: new Date('2026-08-02T10:00:00.000Z')
    })
    const third = await publish({
      title: `${marker} third`,
      city,
      auctionStartsAt: new Date('2026-08-03T10:00:00.000Z')
    })

    const page1 = await list(
      `?city=${encodeURIComponent(city)}&q=${encodeURIComponent(marker)}&limit=2`
    )
    expect(page1.items.map((item) => item.publicId)).toEqual([
      first.property.publicId,
      second.property.publicId
    ])
    expect((page1.body.data as PublicPropertyListOut).total).toBe(3)
    const nextCursor = (page1.body.meta as { nextCursor?: string | null })
      .nextCursor
    expect(nextCursor).toBeTruthy()
    expect((page1.body.meta as { limit?: number }).limit).toBe(2)

    const page2 = await list(
      `?city=${encodeURIComponent(city)}&q=${encodeURIComponent(marker)}&limit=2&cursor=${encodeURIComponent(nextCursor ?? '')}`
    )
    expect(page2.items.map((item) => item.publicId)).toEqual([
      third.property.publicId
    ])
    expect((page2.body.data as PublicPropertyListOut).total).toBe(3)
    expect(
      (page2.body.meta as { nextCursor?: string | null }).nextCursor
    ).toBeNull()

    const allIds = [...page1.items, ...page2.items].map((item) => item.publicId)
    expect(new Set(allIds).size).toBe(3)
  })

  it('skips search hits that are no longer public and ends paging exactly', async () => {
    const marker = crypto.randomUUID()
    const city = `Stale${marker.slice(0, 8)}`
    const stale = await publish({
      title: `${marker} stale`,
      city,
      auctionStartsAt: new Date('2026-09-01T10:00:00.000Z')
    })
    const first = await publish({
      title: `${marker} first`,
      city,
      auctionStartsAt: new Date('2026-09-02T10:00:00.000Z')
    })
    const second = await publish({
      title: `${marker} second`,
      city,
      auctionStartsAt: new Date('2026-09-03T10:00:00.000Z')
    })
    const trailing = await publish({
      title: `${marker} trailing`,
      city,
      auctionStartsAt: new Date('2026-09-04T10:00:00.000Z')
    })
    // Postgres moves on while the search index still lists them.
    await app.prisma.property.updateMany({
      where: { id: { in: [stale.property.id, trailing.property.id] } },
      data: { status: 'DRAFT' }
    })

    const page = await list(
      `?city=${encodeURIComponent(city)}&q=${encodeURIComponent(marker)}&limit=2`
    )
    expect(page.items.map((item) => item.publicId)).toEqual([
      first.property.publicId,
      second.property.publicId
    ])
    expect(
      (page.body.meta as { nextCursor?: string | null }).nextCursor
    ).toBeNull()
    expect((page.body.data as { totalCapped?: boolean }).totalCapped).toBe(
      false
    )
  })

  it('filters by state and city ignoring case', async () => {
    const marker = crypto.randomUUID()
    const stateCode = 'Himachal Pradesh'
    const city = `HpCity${marker.slice(0, 8)}`
    const match = await publish({
      title: `hp${marker.slice(0, 8)}`,
      city,
      stateCode
    })

    const byState = await list(
      `?stateCode=${encodeURIComponent(stateCode)}&city=${encodeURIComponent(city)}`
    )
    expect(byState.items.map((item) => item.publicId)).toEqual([
      match.property.publicId
    ])
    expect(byState.items[0]?.address.stateCode).toBe(stateCode)

    const lowerCase = await list(
      `?stateCode=${encodeURIComponent(stateCode.toLowerCase())}&city=${encodeURIComponent(city.toUpperCase())}`
    )
    expect(lowerCase.items.map((item) => item.publicId)).toEqual([
      match.property.publicId
    ])
  })

  it('filters by a city that uses the observed VARCHAR cap', async () => {
    const marker = crypto.randomUUID()
    const city = `LongCity ${marker.slice(0, 8)} ${'x'.repeat(200)}`.slice(
      0,
      LISTING_FIELD_MAX.city
    )
    const match = await publish({
      title: `longcity${marker.slice(0, 8)}`,
      city
    })

    const byCity = await list(`?city=${encodeURIComponent(city)}`)
    expect(byCity.items.map((item) => item.publicId)).toEqual([
      match.property.publicId
    ])
    expect(byCity.items[0]?.address.city).toBe(city)
  })

  it('omits draft properties and internal fields from list cards', async () => {
    const marker = `omit${crypto.randomUUID().slice(0, 8)}`
    const published = await publish({ title: `${marker} live` })
    await seedPublishableProperty(app.prisma, adminId, {
      sourceId,
      title: `${marker} draft`
    })

    const { body, items } = await list(`?q=${encodeURIComponent(marker)}`)
    expect(items.map((item) => item.publicId)).toEqual([
      published.property.publicId
    ])
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain('storageKey')
    expect(serialized).not.toContain('storageBucket')
    expect(serialized).not.toContain('sourceAuctionId')
    expect(serialized).not.toContain('scraper')
    expect(items[0]).not.toHaveProperty('subType')
    expect(items[0]).not.toHaveProperty('description')
  })

  it('rejects unknown filters and over-limit query values', async () => {
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/public/properties?bankName=Union'
      }),
      400,
      'INVALID_QUERY'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties?q=${'a'.repeat(2001)}`
      }),
      400,
      'INVALID_QUERY'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/public/properties?limit=101'
      }),
      400,
      'INVALID_QUERY'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/public/properties?reservePriceMin=20&reservePriceMax=10'
      }),
      400,
      'INVALID_QUERY'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/public/properties?auctionStartsAfter=2026-12-01T00:00:00.000Z&auctionStartsBefore=2026-09-01T00:00:00.000Z'
      }),
      400,
      'INVALID_QUERY'
    )
  })

  it('rate-limits anonymous public discovery when a cap is set', async () => {
    const previous = {
      enabled: env.PUBLIC_DISCOVERY_RATE_LIMIT_ENABLED,
      max: env.PUBLIC_DISCOVERY_RATE_LIMIT_MAX
    }
    env.PUBLIC_DISCOVERY_RATE_LIMIT_ENABLED = true
    env.PUBLIC_DISCOVERY_RATE_LIMIT_MAX = 2
    await resetAuthRateLimits(app.prisma)
    try {
      expectSuccessEnvelope(
        await app.inject({ method: 'GET', url: '/api/v1/public/properties' }),
        200
      )
      expectSuccessEnvelope(
        await app.inject({ method: 'GET', url: '/api/v1/public/properties' }),
        200
      )
      const limited = expectErrorEnvelope(
        await app.inject({ method: 'GET', url: '/api/v1/public/properties' }),
        429,
        'RATE_LIMITED'
      )
      expect(limited.error.retryable).toBe(true)
    } finally {
      env.PUBLIC_DISCOVERY_RATE_LIMIT_ENABLED = previous.enabled
      env.PUBLIC_DISCOVERY_RATE_LIMIT_MAX = previous.max
      await resetAuthRateLimits(app.prisma)
    }
  })

  it('defaults the public list to PROPERTY and exposes other classes on request', async () => {
    const marker = crypto.randomUUID()
    const city = `Asset${marker.slice(0, 8)}`
    const land = await publish({
      title: `${marker} land`,
      city
    })
    const vehicle = await publish({
      title: `${marker} vehicle`,
      city,
      assetClass: 'VEHICLE'
    })

    const defaultList = await list(`?city=${encodeURIComponent(city)}`)
    expect(defaultList.items.map((item) => item.publicId)).toEqual([
      land.property.publicId
    ])

    const vehicles = await list(
      `?city=${encodeURIComponent(city)}&assetClass=VEHICLE`
    )
    expect(vehicles.items.map((item) => item.publicId)).toEqual([
      vehicle.property.publicId
    ])

    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties/${vehicle.property.publicId}`
      }),
      200
    ).data as { assetClass: string; subType: string | null }
    expect(detail.assetClass).toBe('VEHICLE')
  })

  it('filters by geo radius, attributes, and combined text plus price', async () => {
    const marker = crypto.randomUUID()
    const city = `Geo${marker.slice(0, 8)}`
    const nearby = await publish({
      title: `${marker} Vijayanagar plot`,
      addressLine: 'Bommanahalli main road',
      city,
      locality: 'Vijayanagar',
      latitude: 12.9716,
      longitude: 77.5946,
      furnishing: 'Semi-furnished',
      rooms: 2,
      floor: '3',
      totalFloors: '10',
      amenities: ['Reserved Parking', 'Kids Play Area'],
      waterAvailability: 'Borewell',
      electricityStatus: 'Available',
      reservePrice: '2500000.00'
    })
    const far = await publish({
      title: `${marker} far plot`,
      city,
      latitude: 13.0827,
      longitude: 80.2707,
      furnishing: 'Unfurnished',
      rooms: 1,
      amenities: ['Lift'],
      reservePrice: '900000.00'
    })

    const byGeo = await list(
      `?city=${encodeURIComponent(city)}&lat=12.9716&lng=77.5946&radiusKm=2`
    )
    expect(byGeo.items.map((item) => item.publicId)).toEqual([
      nearby.property.publicId
    ])

    const byText = await list(
      `?city=${encodeURIComponent(city)}&q=${encodeURIComponent('Vijayanagar Bommanahalli')}`
    )
    expect(byText.items.map((item) => item.publicId)).toEqual([
      nearby.property.publicId
    ])

    const byFurnishing = await list(
      `?city=${encodeURIComponent(city)}&furnishing=${encodeURIComponent('Semi-furnished')}`
    )
    expect(byFurnishing.items.map((item) => item.publicId)).toEqual([
      nearby.property.publicId
    ])

    const byRooms = await list(`?city=${encodeURIComponent(city)}&rooms=2`)
    expect(byRooms.items.map((item) => item.publicId)).toEqual([
      nearby.property.publicId
    ])

    const byAmenities = await list(
      `?city=${encodeURIComponent(city)}&amenities=${encodeURIComponent('reserved parking,KIDS PLAY AREA')}`
    )
    expect(byAmenities.items.map((item) => item.publicId)).toEqual([
      nearby.property.publicId
    ])

    const byUtilities = await list(
      `?city=${encodeURIComponent(city)}&waterAvailability=Borewell&electricityStatus=Available`
    )
    expect(byUtilities.items.map((item) => item.publicId)).toEqual([
      nearby.property.publicId
    ])

    const combined = await list(
      `?q=${encodeURIComponent(marker)}&lat=12.9716&lng=77.5946&radiusKm=2&reservePriceMin=2000000&furnishing=${encodeURIComponent('Semi-furnished')}`
    )
    expect(combined.items.map((item) => item.publicId)).toEqual([
      nearby.property.publicId
    ])
    expect(far.property.publicId).not.toBe(nearby.property.publicId)

    const byPriceAlias = await list(
      `?city=${encodeURIComponent(city)}&minPrice=2000000&maxPrice=3000000`
    )
    expect(byPriceAlias.items.map((item) => item.publicId)).toEqual([
      nearby.property.publicId
    ])

    const byGeoAlias = await list(
      `?city=${encodeURIComponent(city)}&lat=12.9716&lng=77.5946&radius=2km`
    )
    expect(byGeoAlias.items.map((item) => item.publicId)).toEqual([
      nearby.property.publicId
    ])
  })

  it('rejects incomplete geo query parameters', async () => {
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/public/properties?lat=12.97'
      }),
      400,
      'INVALID_QUERY'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/public/properties?radiusKm=2'
      }),
      400,
      'INVALID_QUERY'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/public/properties?radius=2km'
      }),
      400,
      'INVALID_QUERY'
    )
  })
})
