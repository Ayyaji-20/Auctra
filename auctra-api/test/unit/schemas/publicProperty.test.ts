import { describe, expect, it } from 'vitest'
import { LISTING_FIELD_MAX } from '../../../src/modules/catalogue/listingFieldLimits'
import { listPublicPropertiesQuerySchema } from '../../../src/schemas/publicProperty'

describe('listPublicPropertiesQuerySchema', () => {
  it('accepts the MVP filter allowlist', () => {
    expect(
      listPublicPropertiesQuerySchema.parse({
        q: 'whitefield',
        stateCode: 'KA',
        city: 'Bengaluru',
        locality: 'Whitefield',
        propertyType: 'RESIDENTIAL',
        assetClass: 'VEHICLE',
        reservePriceMin: '1000000',
        reservePriceMax: '5000000',
        auctionStartsAfter: '2026-09-01T00:00:00.000Z',
        auctionStartsBefore: '2026-12-01T00:00:00.000Z',
        upcomingOnly: 'true',
        lat: '12.9716',
        lng: '77.5946',
        radiusKm: '2',
        furnishing: 'Semi-furnished',
        rooms: '2',
        amenities: 'Parking,Gym',
        limit: '20'
      })
    ).toMatchObject({
      q: 'whitefield',
      city: 'Bengaluru',
      upcomingOnly: true,
      assetClass: 'VEHICLE',
      reservePriceMin: 1000000,
      lat: 12.9716,
      lng: 77.5946,
      radiusKm: 2,
      furnishing: 'Semi-furnished',
      rooms: 2,
      amenities: ['Parking', 'Gym'],
      limit: 20
    })
  })

  it('accepts and normalizes sort options and aliases', () => {
    expect(
      listPublicPropertiesQuerySchema.parse({ sort: 'price_asc' }).sort
    ).toBe('price_asc')
    expect(
      listPublicPropertiesQuerySchema.parse({ sort: 'price_desc' }).sort
    ).toBe('price_desc')
    expect(
      listPublicPropertiesQuerySchema.parse({ sort: 'date_asc' }).sort
    ).toBe('date_asc')
    expect(
      listPublicPropertiesQuerySchema.parse({ sort: 'date_desc' }).sort
    ).toBe('date_desc')
    expect(
      listPublicPropertiesQuerySchema.parse({ sort: 'price_low_to_high' }).sort
    ).toBe('price_asc')
    expect(
      listPublicPropertiesQuerySchema.parse({ sort: 'price_high_to_low' }).sort
    ).toBe('price_desc')
    expect(
      listPublicPropertiesQuerySchema.parse({ sort: 'soonest' }).sort
    ).toBe('date_asc')
    expect(listPublicPropertiesQuerySchema.parse({ sort: 'latest' }).sort).toBe(
      'date_desc'
    )
    expect(listPublicPropertiesQuerySchema.parse({ sort: 'newest' }).sort).toBe(
      'newest'
    )
  })

  it('rejects unknown filters', () => {
    const result = listPublicPropertiesQuerySchema.safeParse({
      q: 'plot',
      bankName: 'Union Bank'
    })
    expect(result.success).toBe(false)
  })

  it('accepts listing text filters within the observed VARCHAR caps', () => {
    const city = `Bengaluru ${'x'.repeat(200)}`.slice(0, LISTING_FIELD_MAX.city)
    expect(listPublicPropertiesQuerySchema.parse({ city }).city).toBe(city)
    expect(
      listPublicPropertiesQuerySchema.parse({
        stateCode: 'Himachal Pradesh'
      }).stateCode
    ).toBe('Himachal Pradesh')
    expect(
      listPublicPropertiesQuerySchema.safeParse({
        city: 'c'.repeat(LISTING_FIELD_MAX.city + 1)
      }).success
    ).toBe(false)
  })

  it('rejects q over 2000 characters and limit over 100', () => {
    expect(
      listPublicPropertiesQuerySchema.safeParse({ q: 'a'.repeat(2001) }).success
    ).toBe(false)
    expect(
      listPublicPropertiesQuerySchema.safeParse({ limit: 101 }).success
    ).toBe(false)
    expect(
      listPublicPropertiesQuerySchema.safeParse({ limit: 0 }).success
    ).toBe(false)
  })

  it('rejects inverted price and date ranges', () => {
    expect(
      listPublicPropertiesQuerySchema.safeParse({
        reservePriceMin: 20,
        reservePriceMax: 10
      }).success
    ).toBe(false)
    expect(
      listPublicPropertiesQuerySchema.safeParse({
        auctionStartsAfter: '2026-12-01T00:00:00.000Z',
        auctionStartsBefore: '2026-09-01T00:00:00.000Z'
      }).success
    ).toBe(false)
    expect(
      listPublicPropertiesQuerySchema.safeParse({ lat: 12.97 }).success
    ).toBe(false)
    expect(
      listPublicPropertiesQuerySchema.safeParse({ radiusKm: 2 }).success
    ).toBe(false)
  })

  it('accepts minPrice, maxPrice, and radius=2km aliases', () => {
    expect(
      listPublicPropertiesQuerySchema.parse({
        minPrice: '1000000',
        maxPrice: '5000000',
        lat: '12.9716',
        lng: '77.5946',
        radius: '2km'
      })
    ).toMatchObject({
      reservePriceMin: 1000000,
      reservePriceMax: 5000000,
      radiusKm: 2
    })
    expect(
      listPublicPropertiesQuerySchema.parse({
        reservePriceMin: 1000000,
        minPrice: 1000000,
        lat: 12.9716,
        lng: 77.5946,
        radiusKm: 2,
        radius: '2 km'
      })
    ).toMatchObject({
      reservePriceMin: 1000000,
      radiusKm: 2
    })
  })

  it('accepts location slug, listedWithinDays, and auctionMonth', () => {
    expect(
      listPublicPropertiesQuerySchema.parse({
        location: 'bengaluru',
        listedWithinDays: '2',
        auctionMonth: '2026-11'
      })
    ).toMatchObject({
      location: 'bengaluru',
      listedWithinDays: 2,
      auctionMonth: '2026-11'
    })

    expect(
      listPublicPropertiesQuerySchema.safeParse({ listedWithinDays: 0 }).success
    ).toBe(false)
    expect(
      listPublicPropertiesQuerySchema.safeParse({ listedWithinDays: 91 })
        .success
    ).toBe(false)
    expect(
      listPublicPropertiesQuerySchema.safeParse({ auctionMonth: '2026-1' })
        .success
    ).toBe(false)
    expect(
      listPublicPropertiesQuerySchema.safeParse({ auctionMonth: 'November' })
        .success
    ).toBe(false)
  })

  it('rejects alias conflicts and radius without coordinates', () => {
    expect(
      listPublicPropertiesQuerySchema.safeParse({
        minPrice: 10,
        reservePriceMin: 20
      }).success
    ).toBe(false)
    expect(
      listPublicPropertiesQuerySchema.safeParse({
        radiusKm: 2,
        radius: '5km',
        lat: 12.97,
        lng: 77.59
      }).success
    ).toBe(false)
    expect(
      listPublicPropertiesQuerySchema.safeParse({ radius: '2km' }).success
    ).toBe(false)
  })
})
