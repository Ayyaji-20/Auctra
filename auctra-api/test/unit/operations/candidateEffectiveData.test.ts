import { describe, expect, it } from 'vitest'
import {
  buildRecordForRevalidation,
  computeCorrectionFieldDiff,
  effectiveData
} from '../../../src/modules/operations/candidates/candidateEffectiveData'

describe('candidateEffectiveData', () => {
  it('merges normalized and corrected data for effective view', () => {
    const effective = effectiveData(
      {
        property: {
          title: 'Original',
          address: { line1: 'A', city: 'Bengaluru' }
        },
        auction: { bankName: 'Union Bank' }
      },
      {
        property: { address: { postalCode: '560001' } },
        auction: { reservePrice: { amount: '100.00', currency: 'INR' } }
      }
    )

    expect(effective.property).toMatchObject({
      title: 'Original',
      address: { line1: 'A', city: 'Bengaluru', postalCode: '560001' }
    })
    expect(effective.auction).toMatchObject({
      bankName: 'Union Bank',
      reservePrice: { amount: '100.00', currency: 'INR' }
    })
  })

  it('builds a revalidation record from raw data and effective property/auction', () => {
    const record = buildRecordForRevalidation(
      {
        recordKey: 'BAANKNET:BN1',
        sourceUrl: 'https://example.invalid/listing/BN1',
        property: { propertyType: 'OTHER' },
        auction: { status: 'SCHEDULED' }
      },
      {
        property: {
          propertyType: 'OTHER',
          address: {
            line1: 'Old',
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
      },
      {
        property: { address: { line1: 'Corrected line' } }
      }
    ) as {
      recordKey: string
      property: { address: { line1: string } }
    }

    expect(record.recordKey).toBe('BAANKNET:BN1')
    expect(record.property.address.line1).toBe('Corrected line')
  })

  it('falls back to raw property and auction when normalized data is empty', () => {
    const record = buildRecordForRevalidation(
      {
        recordKey: 'BAANKNET:BN1',
        sourceUrl: 'https://example.invalid/listing/BN1',
        property: {
          propertyType: 'OTHER',
          address: { city: 'Bengaluru', state: 'KA', country: 'IN' }
        },
        auction: {
          bankName: 'Union Bank',
          reservePrice: { amount: '100.00', currency: 'INR' },
          auctionStartsAt: '2026-09-10T05:30:00Z',
          status: 'SCHEDULED'
        }
      },
      {},
      {
        property: { address: { line1: 'Corrected line' } }
      }
    ) as {
      property: { address: { line1: string; city: string } }
    }

    expect(record.property.address.line1).toBe('Corrected line')
    expect(record.property.address.city).toBe('Bengaluru')
  })

  it('diffs newly allowlisted locality corrections', () => {
    const before = effectiveData(
      {
        property: {
          address: { line1: 'A', city: 'Bengaluru', locality: null }
        }
      },
      null
    )
    const after = effectiveData(before, {
      property: { address: { locality: 'Bommasandra' } }
    })

    expect(computeCorrectionFieldDiff(before, after)).toEqual([
      {
        path: 'property.address.locality',
        before: null,
        after: 'Bommasandra'
      }
    ])
  })

  it('diffs only allowlisted correction paths', () => {
    const before = effectiveData(
      {
        property: {
          title: 'Before',
          address: { line1: 'A', city: 'Bengaluru', state: 'KA' }
        },
        auction: { bankName: 'Union Bank', status: 'SCHEDULED' }
      },
      null
    )
    const after = effectiveData(before, {
      property: { title: 'After', address: { postalCode: '560001' } },
      auction: { status: 'OPEN' },
      identity: { strategy: 'SOURCE_ID' }
    })

    const changes = computeCorrectionFieldDiff(before, after)
    expect(changes.map((change) => change.path).sort()).toEqual(
      ['auction.status', 'property.address.postalCode', 'property.title'].sort()
    )
    expect(changes.find((change) => change.path === 'property.title')).toEqual({
      path: 'property.title',
      before: 'Before',
      after: 'After'
    })
  })

  it('diffs assetClass corrections', () => {
    const before = effectiveData({ assetClass: 'PROPERTY' }, null)
    const after = effectiveData(before, { assetClass: 'VEHICLE' })
    expect(computeCorrectionFieldDiff(before, after)).toEqual([
      { path: 'assetClass', before: 'PROPERTY', after: 'VEHICLE' }
    ])
  })
})
