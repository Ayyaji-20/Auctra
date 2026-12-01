import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsGroup } from '../helpers/rbac'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  getBaanknetSourceId,
  seedPublishableProperty
} from '../helpers/cataloguePersistence'
import { env } from '../../src/config/env'
import type { PublicPropertyListOut } from '../../src/interfaces/publicProperty.interface'

describe('public property list (postgres search)', () => {
  let app!: TestApp
  let adminId!: string
  let sourceId!: string
  let publisherAuth!: Record<string, string>
  const originalFuzzy = env.PUBLIC_SEARCH_FUZZY

  beforeAll(async () => {
    env.PUBLIC_SEARCH_FUZZY = true
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    sourceId = await getBaanknetSourceId(app.prisma)
    publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
  })

  afterAll(async () => {
    env.PUBLIC_SEARCH_FUZZY = originalFuzzy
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
      items: (body.data as PublicPropertyListOut).items,
      nextCursor: (body.meta as Record<string, unknown> | undefined)
        ?.nextCursor as string | undefined,
      total: (body.data as PublicPropertyListOut).total
    }
  }

  it('finds properties by pincode, bank name and bank short code', async () => {
    const marker = crypto.randomUUID()
    const city = `BankCity${marker.slice(0, 8)}`
    const pincode = String(100000 + Math.floor(Math.random() * 899999))
    const sbi = await publish({ title: `First ${marker}`, city })
    const canara = await publish({ title: `Second ${marker}`, city })
    await app.prisma.property.update({
      where: { id: sbi.property.id },
      data: { postalCode: pincode }
    })
    await app.prisma.auction.update({
      where: { id: sbi.auction.id },
      data: { bankName: 'State Bank of India' }
    })
    await app.prisma.auction.update({
      where: { id: canara.auction.id },
      data: { bankName: 'Canara Bank' }
    })
    const ids = async (q: string) =>
      (
        await list(
          `?city=${encodeURIComponent(city)}&q=${encodeURIComponent(q)}`
        )
      ).items.map((item) => item.publicId)

    expect(await ids(pincode)).toEqual([sbi.property.publicId])
    expect(await ids('canara')).toEqual([canara.property.publicId])
    expect(await ids('SBI')).toEqual([sbi.property.publicId])
    expect(await ids('state bank of india')).toContain(sbi.property.publicId)
    expect(await ids(`sbi ${pincode}`)).toEqual([sbi.property.publicId])
    expect(await ids(`canara ${pincode}`)).toEqual([])

    await app.prisma.auction.update({
      where: { id: sbi.auction.id },
      data: { bankName: 'Union Bank of India' }
    })
    expect(await ids('sbi')).toEqual([])
    expect(await ids('ubi')).toEqual([sbi.property.publicId])
  })

  it('selects latest publishable auction and falls back when cancelled', async () => {
    const marker = crypto.randomUUID()
    const city = `AuctionCity${marker.slice(0, 8)}`

    const seeded = await publish({
      title: `MultiAuction ${marker}`,
      city,
      reservePrice: '1000000.00',
      auctionStartsAt: new Date('2026-10-10T10:00:00.000Z')
    })

    // Add a second, later auction
    const laterAuction = await app.prisma.auction.create({
      data: {
        propertyId: seeded.property.id,
        sourceListingId: seeded.listing.id,
        reservePrice: '2000000.00',
        auctionStartsAt: new Date('2026-12-15T10:00:00.000Z'),
        status: 'SCHEDULED'
      }
    })

    // Listing should reflect the later auction
    const initialList = await list(`?city=${encodeURIComponent(city)}`)
    expect(initialList.items).toHaveLength(1)
    expect(Number(initialList.items[0]?.reservePrice)).toBe(2000000)

    // Cancel the later auction
    await app.prisma.auction.update({
      where: { id: laterAuction.id },
      data: { status: 'CANCELLED' }
    })

    // Listing should fall back to the earlier auction
    const fallbackList = await list(`?city=${encodeURIComponent(city)}`)
    expect(fallbackList.items).toHaveLength(1)
    expect(Number(fallbackList.items[0]?.reservePrice)).toBe(1000000)
  })

  it('immediately drops unpublished property from listing', async () => {
    const marker = crypto.randomUUID()
    const city = `UnpublishCity${marker.slice(0, 8)}`

    const seeded = await publish({
      title: `WillUnpublish ${marker}`,
      city,
      reservePrice: '1500000.00',
      auctionStartsAt: new Date('2026-11-20T10:00:00.000Z')
    })

    const before = await list(`?city=${encodeURIComponent(city)}`)
    expect(before.items).toHaveLength(1)

    // Unpublish
    const prop = await app.prisma.property.findUniqueOrThrow({
      where: { id: seeded.property.id },
      select: { version: true }
    })
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${seeded.property.id}/publication`,
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: {
          action: 'UNPUBLISH',
          version: prop.version,
          reasonCode: 'OPERATOR_DECISION'
        }
      }),
      200
    )

    const after = await list(`?city=${encodeURIComponent(city)}`)
    expect(after.items).toHaveLength(0)
  })

  it('returns empty result for query with only spaces or punctuation', async () => {
    const emptyResult1 = await list('?q=%20%20%20')
    expect(emptyResult1.items).toHaveLength(0)

    const emptyResult2 = await list('?q=!!!')
    expect(emptyResult2.items).toHaveLength(0)
  })

  it('supports fuzzy typo search when enabled and disables it when turned off', async () => {
    const marker = crypto.randomUUID().slice(0, 8)
    const city = `FuzzyCity${marker}`
    const uniqueTitle = `Apartment in Kothrud ${marker}`

    await publish({
      title: uniqueTitle,
      locality: 'Kothrud',
      city,
      reservePrice: '3000000.00',
      auctionStartsAt: new Date('2026-11-20T10:00:00.000Z')
    })

    // "kotrud" matches "Kothrud" via trigram word similarity
    env.PUBLIC_SEARCH_FUZZY = true
    const withFuzzy = await list(`?city=${encodeURIComponent(city)}&q=kotrud`)
    expect(withFuzzy.items.some((i) => i.title === uniqueTitle)).toBe(true)

    // When fuzzy is off, exact word is required
    env.PUBLIC_SEARCH_FUZZY = false
    const withoutFuzzy = await list(
      `?city=${encodeURIComponent(city)}&q=kotrud`
    )
    expect(withoutFuzzy.items.some((i) => i.title === uniqueTitle)).toBe(false)

    env.PUBLIC_SEARCH_FUZZY = true
  })

  it('limits a location search to 2 km when no radius is given', async () => {
    const city = `GeoCity${crypto.randomUUID().slice(0, 8)}`
    const near = await publish({
      title: 'About 1 km away',
      city,
      latitude: 10.51,
      longitude: 76.5
    })
    const far = await publish({
      title: 'About 4.4 km away',
      city,
      latitude: 10.54,
      longitude: 76.5
    })
    const around = `?city=${encodeURIComponent(city)}&lat=10.5&lng=76.5`

    const defaultRadius = await list(around)
    expect(defaultRadius.items.map((item) => item.publicId)).toEqual([
      near.property.publicId
    ])

    const wideRadius = await list(`${around}&radiusKm=10`)
    expect(wideRadius.items.map((item) => item.publicId).sort()).toEqual(
      [near.property.publicId, far.property.publicId].sort()
    )
  })

  it('lists an auction without a start date last and leaves it out of upcoming', async () => {
    const city = `DateCity${crypto.randomUUID().slice(0, 8)}`
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000)
    const dated = await publish({
      title: 'Dated',
      city,
      auctionStartsAt: inDays(30)
    })
    const undated = await publish({
      title: 'Undated',
      city,
      auctionStartsAt: inDays(31)
    })
    await app.prisma.auction.update({
      where: { id: undated.auction.id },
      data: { auctionStartsAt: null, auctionEndsAt: null }
    })

    for (const sort of ['date_asc', 'date_desc']) {
      const page = await list(`?city=${encodeURIComponent(city)}&sort=${sort}`)
      expect(page.items.map((item) => item.publicId)).toEqual([
        dated.property.publicId,
        undated.property.publicId
      ])
    }

    const upcoming = await list(
      `?city=${encodeURIComponent(city)}&upcomingOnly=true`
    )
    expect(upcoming.items.map((item) => item.publicId)).toEqual([
      dated.property.publicId
    ])
  })

  it('pages through tied auction dates without repeating or skipping', async () => {
    const city = `PageCity${crypto.randomUUID().slice(0, 8)}`
    const startsAt = new Date('2026-12-05T10:00:00.000Z')
    const seeded = await Promise.all(
      [1, 2, 3].map((n) =>
        publish({
          title: `Tied ${n}`,
          city,
          reservePrice: '1000000.00',
          auctionStartsAt: startsAt
        })
      )
    )

    for (const sort of ['date_asc', 'date_desc', 'price_asc', 'price_desc']) {
      const seen: string[] = []
      let cursor: string | undefined
      do {
        const page = await list(
          `?city=${encodeURIComponent(city)}&sort=${sort}&limit=2${
            cursor ? `&cursor=${cursor}` : ''
          }`
        )
        expect(page.total).toBe(3)
        seen.push(...page.items.map((item) => item.publicId))
        cursor = page.nextCursor ?? undefined
      } while (cursor)
      expect(seen.sort()).toEqual(seeded.map((s) => s.property.publicId).sort())
    }
  })

  it('rejects malformed, Elasticsearch or tampered cursors with 400 INVALID_CURSOR', async () => {
    await publish({
      title: `CursorTarget ${crypto.randomUUID()}`,
      auctionStartsAt: new Date('2026-12-10T10:00:00.000Z')
    })
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString('base64url')
    const cases = [
      'not-base64-json',
      encode({ sort: ['2026-11-20T10:00:00.000Z', crypto.randomUUID()] }),
      encode({ sortValue: '2026-11-20 10:00:00+00', id: 'not-a-uuid' }),
      encode({ sortValue: 'not-a-date', id: crypto.randomUUID() })
    ]
    for (const cursor of cases) {
      expectErrorEnvelope(
        await app.inject({
          method: 'GET',
          url: `/api/v1/public/properties?cursor=${cursor}`
        }),
        400,
        'INVALID_CURSOR'
      )
    }
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties?sort=price_asc&cursor=${encode({
          sortValue: '2026-11-20 10:00:00+00',
          id: crypto.randomUUID()
        })}`
      }),
      400,
      'INVALID_CURSOR'
    )
  })
})
