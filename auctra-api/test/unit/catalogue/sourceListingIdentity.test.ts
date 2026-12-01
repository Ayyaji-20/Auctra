import { describe, expect, it, vi } from 'vitest'
import type { DbClient } from '../../../src/infra/db'
import { resolveSourceListingByIdentity } from '../../../src/modules/catalogue/sourceListingIdentity.service'
import type { IngestionRecord } from '../../../src/modules/ingestion/contracts/v1/record'

function baseRecord(overrides: Partial<IngestionRecord> = {}): IngestionRecord {
  return {
    recordKey: 'BAANKNET:BN123',
    sourceRecordId: 'BN123',
    sourcePropertyId: null,
    sourceUrl: 'https://example.invalid/listing/BN123',
    observedAt: '2026-08-15T08:31:00Z',
    identity: {
      strategy: 'SOURCE_ID',
      fallbackFingerprint: null,
      fingerprintVersion: null
    },
    hashes: {
      listingHash: 'a'.repeat(64),
      auctionHash: 'b'.repeat(64),
      hashVersion: '1'
    },
    property: {
      propertyType: 'OTHER',
      title: null,
      description: null,
      address: {
        line1: 'source address',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: null,
        country: 'IN'
      },
      area: { value: '1200.00', unit: 'SQ_FT' }
    },
    auction: {
      bankName: 'Union Bank',
      bankBranch: null,
      reservePrice: { amount: '5500000.00', currency: 'INR' },
      emdAmount: null,
      auctionStartsAt: '2026-09-10T05:30:00Z',
      auctionEndsAt: null,
      status: 'SCHEDULED'
    },
    documents: [],
    ...overrides
  }
}

describe('sourceListingIdentity.service', () => {
  it('resolves by sourceId and sourceRecordId', async () => {
    const listing = { id: 'listing-1' }
    const findFirst = vi.fn().mockResolvedValue(listing)
    const record = baseRecord()

    const result = await resolveSourceListingByIdentity(
      { sourceListing: { findFirst } } as unknown as DbClient,
      'source-1',
      record
    )

    expect(result).toBe(listing)
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        sourceId: 'source-1',
        sourceRecordId: 'BN123'
      }
    })
  })

  it('resolves fingerprint listings when sourceRecordId is absent', async () => {
    const listing = { id: 'listing-fp' }
    const findFirst = vi.fn().mockResolvedValue(listing)
    const fingerprint = '1'.repeat(64)
    const record = baseRecord({
      sourceRecordId: null,
      recordKey: 'BAANKNET:FP-001',
      identity: {
        strategy: 'FINGERPRINT',
        fallbackFingerprint: fingerprint,
        fingerprintVersion: '1'
      }
    })

    const result = await resolveSourceListingByIdentity(
      { sourceListing: { findFirst } } as unknown as DbClient,
      'source-1',
      record
    )

    expect(result).toBe(listing)
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        sourceId: 'source-1',
        sourceRecordId: null,
        fallbackIdentityHash: fingerprint
      }
    })
  })

  it('returns null when identity cannot be resolved', async () => {
    const findFirst = vi.fn()
    const record = baseRecord({
      sourceRecordId: null,
      identity: {
        strategy: 'SOURCE_ID',
        fallbackFingerprint: null,
        fingerprintVersion: null
      }
    })

    const result = await resolveSourceListingByIdentity(
      { sourceListing: { findFirst } } as unknown as DbClient,
      'source-1',
      record
    )

    expect(result).toBeNull()
    expect(findFirst).not.toHaveBeenCalled()
  })
})
