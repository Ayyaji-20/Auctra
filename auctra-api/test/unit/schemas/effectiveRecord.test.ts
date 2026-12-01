import { describe, expect, it } from 'vitest'
import {
  asEffectiveRecord,
  emptyEffectiveRecord
} from '../../../src/schemas/effectiveRecord'

describe('effectiveRecord', () => {
  it('returns an empty record for non-objects', () => {
    expect(asEffectiveRecord(null)).toEqual(emptyEffectiveRecord())
    expect(asEffectiveRecord('invalid')).toEqual(emptyEffectiveRecord())
  })

  it('keeps known property and auction fields', () => {
    const input = {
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

    expect(asEffectiveRecord(input)).toEqual(input)
  })

  it('keeps top-level assetClass', () => {
    expect(
      asEffectiveRecord({
        assetClass: 'VEHICLE',
        property: { propertyType: 'OTHER' }
      })
    ).toMatchObject({
      assetClass: 'VEHICLE',
      property: { propertyType: 'OTHER' }
    })
    expect(asEffectiveRecord({ assetClass: 'BOAT' }).assetClass).toBeUndefined()
  })
})
