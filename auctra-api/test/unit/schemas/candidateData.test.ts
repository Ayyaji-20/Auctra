import { describe, expect, it } from 'vitest'
import {
  parseCorrectedData,
  parseNormalizedData,
  parseRawData
} from '../../../src/schemas/candidateData'

describe('candidateData parsers', () => {
  it('parses normalized JSON objects', () => {
    const normalized = {
      property: { propertyType: 'OTHER' },
      auction: { status: 'SCHEDULED' }
    }
    expect(parseNormalizedData(normalized)).toEqual(normalized)
    expect(parseNormalizedData(null)).toBeNull()
  })

  it('parses corrected JSON objects', () => {
    const corrected = { property: { title: 'Fixed title' } }
    expect(parseCorrectedData(corrected)).toEqual(corrected)
    expect(parseCorrectedData('invalid')).toBeNull()
  })

  it('validates raw data against ingestion record schema', () => {
    const valid = {
      recordKey: 'BAANKNET:BN1',
      sourceUrl: 'https://example.invalid/listing/BN1',
      observedAt: '2026-09-10T05:30:00Z',
      identity: { strategy: 'SOURCE_ID' },
      hashes: {
        listingHash: 'a'.repeat(64),
        auctionHash: 'b'.repeat(64),
        hashVersion: 'v1'
      },
      property: {
        propertyType: 'OTHER',
        address: {
          line1: 'Line 1',
          city: 'Bengaluru',
          state: 'KA',
          country: 'IN'
        }
      },
      auction: {
        bankName: 'Union Bank',
        reservePrice: { amount: '100.00', currency: 'INR' },
        auctionStartsAt: '2026-09-10T05:30:00Z',
        status: 'SCHEDULED'
      }
    }

    expect(parseRawData(valid)?.recordKey).toBe('BAANKNET:BN1')
    expect(parseRawData({ recordKey: 'incomplete' })).toBeNull()
  })

  it('parses sparse records that omit catalogue content fields', () => {
    const sparse = {
      recordKey: 'BAANKNET:SPARSE',
      sourceRecordId: 'SPARSE',
      sourceUrl: 'https://example.invalid/listing/SPARSE',
      observedAt: '2026-08-15T08:31:00Z',
      identity: { strategy: 'SOURCE_ID' },
      hashes: {
        listingHash: 'a'.repeat(64),
        auctionHash: 'b'.repeat(64),
        hashVersion: '1'
      },
      property: { subType: 'Others' },
      auction: {},
      documents: []
    }

    expect(parseRawData(sparse)?.recordKey).toBe('BAANKNET:SPARSE')
  })
})
