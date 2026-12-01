import { describe, expect, it } from 'vitest'
import { generatePropertyFingerprint } from '../../../src/lib/propertyFingerprint'

describe('generatePropertyFingerprint', () => {
  it('generates identical fingerprints for identical inputs', () => {
    const input1 = {
      publicSnapshotVersion: 2,
      reservePrice: '5000000',
      auctionStartsAt: new Date('2026-10-15T10:00:00.000Z'),
      status: 'ACTIVE'
    }
    const input2 = {
      publicSnapshotVersion: 2,
      reservePrice: '5000000',
      auctionStartsAt: new Date('2026-10-15T10:00:00.000Z'),
      status: 'ACTIVE'
    }

    expect(generatePropertyFingerprint(input1)).toBe(
      generatePropertyFingerprint(input2)
    )
  })

  it('detects reserve price changes', () => {
    const original = {
      publicSnapshotVersion: 1,
      reservePrice: '5000000',
      auctionStartsAt: new Date('2026-10-15T10:00:00.000Z'),
      status: 'ACTIVE'
    }
    const priceDropped = {
      ...original,
      reservePrice: '4500000'
    }

    expect(generatePropertyFingerprint(original)).not.toBe(
      generatePropertyFingerprint(priceDropped)
    )
  })

  it('detects rescheduled auction dates', () => {
    const original = {
      publicSnapshotVersion: 1,
      reservePrice: '5000000',
      auctionStartsAt: new Date('2026-10-15T10:00:00.000Z'),
      status: 'ACTIVE'
    }
    const rescheduled = {
      ...original,
      auctionStartsAt: new Date('2026-11-01T10:00:00.000Z')
    }

    expect(generatePropertyFingerprint(original)).not.toBe(
      generatePropertyFingerprint(rescheduled)
    )
  })

  it('detects public snapshot version bumps', () => {
    const original = {
      publicSnapshotVersion: 1,
      reservePrice: '5000000',
      auctionStartsAt: new Date('2026-10-15T10:00:00.000Z'),
      status: 'ACTIVE'
    }
    const updatedDetails = {
      ...original,
      publicSnapshotVersion: 2
    }

    expect(generatePropertyFingerprint(original)).not.toBe(
      generatePropertyFingerprint(updatedDetails)
    )
  })
})
