import { describe, expect, it } from 'vitest'
import {
  diffCandidateAssetClass,
  diffCandidateAuction,
  diffCandidateProperty
} from '../../../src/modules/catalogue/candidateFieldDiff'
import type {
  EffectiveAuction,
  EffectiveProperty
} from '../../../src/schemas/effectiveRecord'

describe('candidateFieldDiff', () => {
  it('diffs allowlisted property fields', () => {
    const entries = diffCandidateProperty(
      {
        propertyType: 'RESIDENTIAL',
        title: 'Updated title',
        address: {
          line1: '12 MG Road',
          city: 'Bengaluru',
          state: 'KA',
          postalCode: '560001',
          country: 'IN'
        }
      },
      {
        propertyTypeCode: 'RESIDENTIAL',
        addressLine: '12 MG Road',
        city: 'Bengaluru',
        stateCode: 'KA',
        postalCode: '560001',
        title: 'Old title'
      }
    )

    const title = entries.find((entry) => entry.path === 'property.title')
    expect(title?.changed).toBe(true)
    expect(title?.candidateValue).toBe('Updated title')
    expect(title?.catalogueValue).toBe('Old title')

    const city = entries.find((entry) => entry.path === 'property.address.city')
    expect(city?.changed).toBe(false)
  })

  it('treats locality and isCorner as material catalogue differences', () => {
    const entries = diffCandidateProperty(
      {
        propertyType: 'RESIDENTIAL',
        title: 'Same title',
        isCorner: null,
        address: {
          line1: '12 MG Road',
          locality: 'Bommasandra',
          city: 'Bengaluru',
          state: 'KA',
          postalCode: '560001',
          country: 'IN'
        }
      },
      {
        propertyTypeCode: 'RESIDENTIAL',
        addressLine: '12 MG Road',
        locality: 'HSR Layout',
        city: 'Bengaluru',
        stateCode: 'KA',
        postalCode: '560001',
        title: 'Same title',
        isCorner: null
      }
    )

    const locality = entries.find(
      (entry) => entry.path === 'property.address.locality'
    )
    expect(locality).toEqual({
      path: 'property.address.locality',
      candidateValue: 'Bommasandra',
      catalogueValue: 'HSR Layout',
      changed: true
    })
    const corner = entries.find((entry) => entry.path === 'property.isCorner')
    expect(corner?.changed).toBe(false)
    expect(corner?.candidateValue).toBeNull()
  })

  it('treats omitted amenities as equal to an empty catalogue list', () => {
    const entries = diffCandidateProperty(
      {
        propertyType: 'RESIDENTIAL',
        title: 'Title',
        address: {
          line1: '12 MG Road',
          city: 'Bengaluru',
          state: 'KA',
          postalCode: '560001',
          country: 'IN'
        }
      },
      {
        propertyTypeCode: 'RESIDENTIAL',
        addressLine: '12 MG Road',
        city: 'Bengaluru',
        stateCode: 'KA',
        postalCode: '560001',
        title: 'Title',
        amenities: []
      }
    )
    const amenities = entries.find(
      (entry) => entry.path === 'property.amenities'
    )
    expect(amenities?.changed).toBe(false)
  })

  it('returns empty arrays when catalogue rows are missing', () => {
    expect(
      diffCandidateProperty(
        { propertyType: 'OTHER' } as EffectiveProperty,
        null
      )
    ).toEqual([])
    expect(
      diffCandidateAuction(
        { reservePrice: { amount: '1', currency: 'INR' } } as EffectiveAuction,
        null
      )
    ).toEqual([])
    expect(diffCandidateAssetClass('VEHICLE', null)).toEqual([])
  })

  it('diffs top-level assetClass independently of property.subType', () => {
    expect(diffCandidateAssetClass('VEHICLE', 'PROPERTY')).toEqual([
      {
        path: 'assetClass',
        candidateValue: 'VEHICLE',
        catalogueValue: 'PROPERTY',
        changed: true
      }
    ])
    expect(diffCandidateAssetClass(undefined, 'PROPERTY')).toEqual([
      {
        path: 'assetClass',
        candidateValue: 'PROPERTY',
        catalogueValue: 'PROPERTY',
        changed: false
      }
    ])
  })

  it('diffs auction money and date fields', () => {
    const entries = diffCandidateAuction(
      {
        reservePrice: { amount: '2000000.00', currency: 'INR' },
        emdAmount: null,
        auctionStartsAt: '2026-09-01T10:00:00.000Z',
        auctionEndsAt: null,
        bankName: 'Union Bank',
        status: 'SCHEDULED'
      },
      {
        reservePrice: { toString: () => '1500000.00' },
        currency: 'INR',
        emdAmount: { toString: () => '150000.00' },
        auctionStartsAt: new Date('2026-09-01T10:00:00Z'),
        auctionEndsAt: null,
        bankName: 'Union Bank',
        status: 'SCHEDULED'
      }
    )

    const reserve = entries.find(
      (entry) => entry.path === 'auction.reservePrice'
    )
    expect(reserve?.changed).toBe(true)
    expect(reserve?.candidateValue).toBe('2000000.00 INR')
    expect(reserve?.catalogueValue).toBe('1500000.00 INR')
  })

  it('diffs ownership, price per square foot, and indicative market value', () => {
    const changed = diffCandidateProperty(
      {
        propertyType: 'RESIDENTIAL',
        title: 'Same title',
        ownershipOfProperty: 'Freehold',
        pricePerSqFeet: 4500.5,
        address: {
          line1: '12 MG Road',
          city: 'Bengaluru',
          state: 'KA',
          postalCode: '560001',
          country: 'IN'
        }
      },
      {
        propertyTypeCode: 'RESIDENTIAL',
        addressLine: '12 MG Road',
        city: 'Bengaluru',
        stateCode: 'KA',
        postalCode: '560001',
        title: 'Same title',
        ownershipOfProperty: 'Leasehold',
        pricePerSqFeet: { toString: () => '3200.00' }
      }
    )
    expect(
      changed.find((entry) => entry.path === 'property.ownershipOfProperty')
    ).toMatchObject({
      candidateValue: 'Freehold',
      catalogueValue: 'Leasehold',
      changed: true
    })
    expect(
      changed.find((entry) => entry.path === 'property.pricePerSqFeet')
    ).toMatchObject({
      candidateValue: '4500.5',
      catalogueValue: '3200',
      changed: true
    })

    const samePrice = diffCandidateProperty(
      {
        propertyType: 'RESIDENTIAL',
        title: 'Same title',
        ownershipOfProperty: 'Freehold',
        pricePerSqFeet: 4500.5,
        address: {
          line1: '12 MG Road',
          city: 'Bengaluru',
          state: 'KA',
          postalCode: '560001',
          country: 'IN'
        }
      },
      {
        propertyTypeCode: 'RESIDENTIAL',
        addressLine: '12 MG Road',
        city: 'Bengaluru',
        stateCode: 'KA',
        postalCode: '560001',
        title: 'Same title',
        ownershipOfProperty: 'Freehold',
        pricePerSqFeet: { toString: () => '4500.50' }
      }
    )
    expect(
      samePrice.find((entry) => entry.path === 'property.pricePerSqFeet')
    ).toMatchObject({
      candidateValue: '4500.5',
      catalogueValue: '4500.5',
      changed: false
    })

    const auction = diffCandidateAuction(
      {
        reservePrice: { amount: '1500000.00', currency: 'INR' },
        indicativeMarketValue: { amount: '7500000.00', currency: 'INR' },
        emdAmount: null,
        auctionStartsAt: '2026-09-01T10:00:00.000Z',
        auctionEndsAt: null,
        bankName: 'Union Bank',
        status: 'SCHEDULED'
      },
      {
        reservePrice: { toString: () => '1500000.00' },
        currency: 'INR',
        emdAmount: null,
        indicativeMarketValue: { toString: () => '5000000.00' },
        auctionStartsAt: new Date('2026-09-01T10:00:00Z'),
        auctionEndsAt: null,
        bankName: 'Union Bank',
        status: 'SCHEDULED'
      }
    )
    expect(
      auction.find((entry) => entry.path === 'auction.indicativeMarketValue')
    ).toMatchObject({
      candidateValue: '7500000 INR',
      catalogueValue: '5000000 INR',
      changed: true
    })
  })

  it('diffs auction enrichment fields used on confirm-no-change', () => {
    const entries = diffCandidateAuction(
      {
        reservePrice: { amount: '1500000.00', currency: 'INR' },
        emdAmount: null,
        auctionStartsAt: '2026-09-01T10:00:00.000Z',
        auctionEndsAt: null,
        bankName: 'Union Bank',
        bankAddress: 'LIC BUILDING...',
        legalAction: 'Under SARFAESI',
        status: 'SCHEDULED'
      },
      {
        reservePrice: { toString: () => '1500000.00' },
        currency: 'INR',
        emdAmount: null,
        auctionStartsAt: new Date('2026-09-01T10:00:00Z'),
        auctionEndsAt: null,
        bankName: 'Union Bank',
        bankAddress: null,
        legalAction: null,
        status: 'SCHEDULED'
      }
    )

    expect(
      entries.find((entry) => entry.path === 'auction.legalAction')
    ).toMatchObject({
      candidateValue: 'Under SARFAESI',
      catalogueValue: null,
      changed: true
    })
    expect(
      entries.find((entry) => entry.path === 'auction.bankAddress')
    ).toMatchObject({ changed: true })
  })
})
