import { describe, expect, it } from 'vitest'
import {
  profileFromListingData,
  profileFromProperty,
  type PropertyMatchRow
} from '../../../../src/modules/catalogue/matching/profile'
import {
  compareProfiles,
  nameSimilarity
} from '../../../../src/modules/catalogue/matching/propertyMatch'

type Listing = {
  title?: string
  line1?: string
  locality?: string
  city?: string
  postalCode?: string
  borrowerName?: string
  ownerName?: string
  latitude?: string
  longitude?: string
  area?: { value: string; unit: string }
  projectName?: string
  floor?: string
  bankName?: string
  branchIfsc?: string
  reservePrice?: string
  auctionStartsAt?: string
}

function profile(listing: Listing) {
  const { line1, locality, city = 'Mumbai', postalCode, reservePrice } = listing
  const { bankName, branchIfsc, auctionStartsAt, ...property } = listing
  return profileFromListingData({
    property: {
      ...property,
      propertyType: 'RESIDENTIAL',
      address: { line1, locality, city, state: 'Maharashtra', postalCode }
    },
    auction: {
      bankName,
      branchIfsc,
      auctionStartsAt,
      reservePrice: reservePrice ? { amount: reservePrice } : undefined
    }
  })
}

const compare = (a: Listing, b: Listing) =>
  compareProfiles(profile(a), profile(b))

describe('compareProfiles', () => {
  describe('generic titles ("House for sale in Mumbai")', () => {
    const title = 'House for sale in Mumbai'

    it('blocks listings with different borrowers', () => {
      const result = compare(
        { title, borrowerName: 'Ramesh Kumar Shah', line1: 'Andheri West' },
        { title, borrowerName: 'Sunita Devi Patil', line1: 'Andheri West' }
      )
      expect(result.decision).toBe('BLOCKED')
      expect(result.blockedBy).toContain('different borrower')
    })

    it('blocks listings with different plot numbers', () => {
      const result = compare(
        { title, line1: 'Plot 12, Sector 4, Vashi' },
        { title, line1: 'Plot 47, Vashi' }
      )
      expect(result.decision).toBe('BLOCKED')
      expect(result.blockedBy[0]).toMatch(/no address numbers in common/)
    })

    it('does not judge on title, city and area alone', () => {
      const result = compare(
        { title, area: { value: '1000', unit: 'SQ_FT' } },
        { title, area: { value: '1010', unit: 'SQ_FT' } }
      )
      expect(result.decision).toBe('INSUFFICIENT')
    })
  })

  it('recognises the same property written differently by two banks', () => {
    const result = compare(
      {
        line1: 'Flat No. 302, Sai Apts, Nr. MG Rd',
        borrowerName: 'M/s. ABC Traders Pvt. Ltd.',
        area: { value: '1200', unit: 'SQ_FT' },
        postalCode: '400053',
        reservePrice: '5000000'
      },
      {
        line1: 'Flat 302, Sai Apartments, near MG Road',
        borrowerName: 'ABC Traders Private Limited',
        area: { value: '111.5', unit: 'SQ_M' },
        reservePrice: '4500000'
      }
    )
    expect(result.decision).toBe('LIKELY')
    expect(result.score).toBe(1)
    expect(result.reasons).toEqual(
      expect.arrayContaining([
        'same borrower',
        'address numbers match (302)',
        'similar address line',
        'area within 0%'
      ])
    )
  })

  it('skips missing fields instead of counting them against', () => {
    const result = compare(
      { borrowerName: 'Ramesh Kumar Shah', line1: 'Plot 12, Vashi' },
      {
        borrowerName: 'Shri Ramesh Kumar Shah',
        line1: 'Plot No 12',
        postalCode: '400703',
        bankName: 'State Bank of India'
      }
    )
    expect(result.decision).toBe('LIKELY')
    expect(result.blockedBy).toEqual([])
  })

  it('does not count a re-auction price or date against a match', () => {
    const base = { borrowerName: 'Ramesh Kumar Shah', line1: 'Plot 12, Vashi' }
    const first = compare(base, base)
    const reauction = compare(
      {
        ...base,
        reservePrice: '5000000',
        auctionStartsAt: '2026-01-10T05:30:00Z'
      },
      {
        ...base,
        reservePrice: '4000000',
        auctionStartsAt: '2026-04-10T05:30:00Z'
      }
    )
    expect(reauction.score).toBe(first.score)
    expect(reauction.decision).toBe('LIKELY')
  })

  it('counts a matching price and auction date as extra evidence', () => {
    const listing = {
      reservePrice: '5000000',
      auctionStartsAt: '2026-01-10T05:30:00Z',
      postalCode: '400703',
      line1: 'Sai Residency, Vashi'
    }
    const result = compare(listing, listing)
    expect(result.reasons).toEqual(
      expect.arrayContaining(['same reserve price', 'same auction date'])
    )
  })

  it('blocks locations more than a kilometre apart', () => {
    const result = compare(
      { latitude: '19.0760', longitude: '72.8777', line1: 'Plot 12' },
      { latitude: '19.1360', longitude: '72.8777', line1: 'Plot 12' }
    )
    expect(result.decision).toBe('BLOCKED')
    expect(result.blockedBy).toEqual(['6.7 km apart'])
  })

  it('blocks areas that differ by more than 25%', () => {
    const result = compare(
      { area: { value: '1000', unit: 'SQ_FT' }, line1: 'Plot 12' },
      { area: { value: '2000', unit: 'SQ_FT' }, line1: 'Plot 12' }
    )
    expect(result.decision).toBe('BLOCKED')
    expect(result.blockedBy).toEqual(['area differs by 50%'])
  })

  it('treats a shared sector number with different flats as weak, not a match', () => {
    const result = compare(
      { line1: 'Flat 302, Sector 21, Kharghar' },
      { line1: 'Flat 405, Sector 21, Kharghar' }
    )
    expect(result.reasons).not.toContainEqual(
      expect.stringMatching(/address numbers match/)
    )
  })

  it('matches project and floor only when both are known', () => {
    const result = compare(
      { projectName: 'Lodha Palava', floor: '3rd Floor', line1: 'Wing B' },
      { projectName: 'LODHA PALAVA', floor: '3', line1: 'Wing B' }
    )
    expect(result.reasons).toContain('same project and floor')
  })

  it('compares a catalogue property row with an incoming listing', () => {
    const row: PropertyMatchRow = {
      addressLine: 'Flat 302, Sai Apartments, near MG Road',
      locality: null,
      city: 'Bombay',
      stateCode: 'MH',
      postalCode: '400053',
      borrowerName: 'ABC Traders Private Limited',
      ownerName: null,
      guarantorName: null,
      latitude: null,
      longitude: null,
      areaValue: '1200' as never,
      areaUnit: 'SQ_FT',
      builtUpAreaValue: null,
      builtUpAreaUnit: null,
      carpetAreaValue: null,
      carpetAreaUnit: null,
      projectName: null,
      floor: null
    }
    const property = profileFromProperty(row)
    expect(property.city).toBe('mumbai')
    expect(property.state).toBe('maharashtra')

    const result = compareProfiles(
      property,
      profile({
        line1: 'Flat No. 302, Sai Apts, Nr. MG Rd',
        borrowerName: 'M/s ABC Traders Pvt Ltd',
        postalCode: '400053'
      })
    )
    expect(result.decision).toBe('LIKELY')
  })
})

describe('nameSimilarity', () => {
  it.each([
    ['abc traders private limited', 'abc traders', 1],
    ['xyz private limited', 'abc private limited', 0],
    ['ramesh kumar shah', 'ramesh kumar', 1],
    ['rk sharma', 'ramesh kumar sharma', 0.5],
    ['', 'ramesh', 0]
  ])('%j vs %j = %d', (a, b, expected) => {
    expect(nameSimilarity(a, b)).toBe(expected)
  })

  it('does not treat a single shared word as the same person', () => {
    const result = compare(
      { borrowerName: 'Kumar', line1: 'Plot 12' },
      { borrowerName: 'Ramesh Kumar', line1: 'Plot 12' }
    )
    expect(result.reasons).not.toContain('same borrower')
    expect(result.blockedBy).toEqual([])
  })
})
