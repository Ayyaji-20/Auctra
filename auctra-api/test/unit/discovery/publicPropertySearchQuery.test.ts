import { describe, expect, it } from 'vitest'
import {
  buildPublicSearchOrder,
  buildPublicSearchWhere,
  searchTerms
} from '../../../src/modules/discovery/publicPropertySearchQuery'

const now = new Date('2026-11-17T00:00:00.000Z')

describe('searchTerms', () => {
  it('lower-cases, splits on punctuation and drops repeats', () => {
    expect(searchTerms('3 BHK Flat, Andheri-West flat')).toEqual([
      '3',
      'bhk',
      'flat',
      'andheri',
      'west'
    ])
  })

  it('keeps Indic words whole', () => {
    expect(searchTerms('मुंबई फ्लैट')).toEqual(['मुंबई', 'फ्लैट'])
  })

  it('returns no terms for punctuation only and caps at 10', () => {
    expect(searchTerms('!!! ---')).toEqual([])
    expect(searchTerms('a b c d e f g h i j k l')).toHaveLength(10)
  })
})

describe('buildPublicSearchWhere', () => {
  it('always limits to listable properties of the default asset class', () => {
    const where = buildPublicSearchWhere({}, { fuzzy: false, now })
    expect(where.sql).toContain(`p.status = 'ACTIVE'`)
    expect(where.sql).toContain('p.current_auction_id IS NOT NULL')
    expect(where.values).toEqual(['PROPERTY'])
  })

  it('passes user input only as bound values', () => {
    const where = buildPublicSearchWhere(
      { city: "Pune'; DROP TABLE properties; --", query: 'flat' },
      { fuzzy: false, now }
    )
    expect(where.sql).not.toContain('DROP TABLE')
    expect(where.values).toContain("Pune'; DROP TABLE properties; --")
  })

  it('matches nothing when the text query has no words', () => {
    const where = buildPublicSearchWhere({ query: '!!!' }, { fuzzy: true, now })
    expect(where.sql).toContain('FALSE')
  })

  it('adds typo matching only for words of four or more letters', () => {
    const fuzzy = buildPublicSearchWhere(
      { query: 'bhk kotrud' },
      { fuzzy: true, now }
    )
    expect(fuzzy.sql.match(/<%/g)).toHaveLength(3)
    const exact = buildPublicSearchWhere(
      { query: 'bhk kotrud' },
      { fuzzy: false, now }
    )
    expect(exact.sql).not.toContain('<%')
  })

  it('requires every word to match and ignores filler words', () => {
    const where = buildPublicSearchWhere(
      { query: '2 BHK flat in Pune' },
      { fuzzy: false, now }
    )
    expect(where.sql.match(/plainto_tsquery/g)).toHaveLength(4)
    expect(where.values).not.toContain('in')
    expect(where.sql).not.toMatch(/plainto_tsquery\('simple', \?\) OR \(/)
  })

  it('adds no text condition when every word is a filler word', () => {
    const where = buildPublicSearchWhere(
      { query: 'property for sale' },
      { fuzzy: false, now }
    )
    expect(where.sql).not.toContain('plainto_tsquery')
    expect(where.sql).not.toContain('FALSE')
  })

  it('matches a bank code as its full name phrase', () => {
    const where = buildPublicSearchWhere(
      { query: 'sbi pune' },
      { fuzzy: false, now }
    )
    expect(where.sql).toContain('phraseto_tsquery')
    expect(where.values).toContain('State Bank of India')
  })

  it('uses a 2 km radius when none is given', () => {
    const where = buildPublicSearchWhere(
      { lat: 18.52, lng: 73.85 },
      { fuzzy: false, now }
    )
    expect(where.values.at(-1)).toBe(2)
  })

  it('treats upcomingOnly as starting from now and excludes missing dates', () => {
    const where = buildPublicSearchWhere(
      { upcomingOnly: true, auctionStartsAfter: new Date('2020-01-01') },
      { fuzzy: false, now }
    )
    expect(where.values).toContain(now)
    expect(where.sql).toContain(`< 'infinity'::timestamptz`)
  })
  it('filters by locationId when provided', () => {
    const locationId = '11111111-2222-3333-4444-555555555555'
    const where = buildPublicSearchWhere({ locationId }, { fuzzy: false, now })
    expect(where.sql).toContain('p.location_id = CAST(? AS uuid)')
    expect(where.values).toContain(locationId)
  })

  it('filters by listedWithinDays relative to the reference timestamp', () => {
    const where = buildPublicSearchWhere(
      { listedWithinDays: 2 },
      { fuzzy: false, now }
    )
    const expectedCutoff = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000)
    expect(where.sql).toContain('p.published_at >= ?')
    expect(where.values).toContainEqual(expectedCutoff)
  })

  it('filters by auctionMonth within IST month boundaries', () => {
    const where = buildPublicSearchWhere(
      { auctionMonth: '2026-12' },
      { fuzzy: false, now }
    )
    // 2026-12-01 00:00:00 IST = 2026-11-30 18:30:00 UTC
    // 2027-01-01 00:00:00 IST = 2026-12-31 18:30:00 UTC
    const istOffsetMs = 5.5 * 60 * 60 * 1000
    const startUtc = new Date(Date.UTC(2026, 11, 1) - istOffsetMs)
    const endUtc = new Date(Date.UTC(2027, 0, 1) - istOffsetMs)

    expect(where.sql).toContain('p.current_auction_starts_at >= ?')
    expect(where.sql).toContain('p.current_auction_starts_at < ?')
    expect(where.values).toContainEqual(startUtc)
    expect(where.values).toContainEqual(endUtc)
  })

  it('starts the current auctionMonth from now', () => {
    const where = buildPublicSearchWhere(
      { auctionMonth: '2026-11' },
      { fuzzy: false, now }
    )
    const monthStartUtc = new Date(Date.UTC(2026, 10, 1) - 5.5 * 60 * 60 * 1000)
    expect(where.values).toContainEqual(now)
    expect(where.values).not.toContainEqual(monthStartUtc)
  })
})

describe('buildPublicSearchOrder', () => {
  it('defaults to date ascending and keeps missing dates last both ways', () => {
    expect(buildPublicSearchOrder(undefined).key.sql).toContain(`'infinity'`)
    expect(buildPublicSearchOrder('date_desc').key.sql).toContain(`'-infinity'`)
  })

  it('orders newest properties by published_at descending nulls last', () => {
    const newest = buildPublicSearchOrder('newest')
    expect(newest.key.sql).toContain('p.published_at')
    expect(newest.key.sql).toContain(`'-infinity'`)
    expect(newest.direction.sql).toBe('DESC')
  })
})
