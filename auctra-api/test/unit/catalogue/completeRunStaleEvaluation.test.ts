import { describe, expect, it } from 'vitest'
import {
  candidateIdentityKey,
  sourceListingIdentityKey
} from '../../../src/modules/catalogue/sourceListingIdentity.service'
import {
  buildActiveListingsInInventoryScopeWhere,
  listingMatchesInventoryScope,
  parseInventoryRunScope
} from '../../../src/modules/catalogue/staleListingScope'
import { shouldEvaluateStaleOnComplete } from '../../../src/modules/ingestion/crawlRunLifecycle'

describe('completeRunStaleEvaluation helpers', () => {
  it('parses inventory scope fields', () => {
    expect(
      parseInventoryRunScope({ city: 'Bengaluru', bank: 'Union Bank' })
    ).toEqual({
      city: 'Bengaluru',
      bank: 'Union Bank'
    })
  })

  it('evaluates stale only for complete scoped inventory runs without page limits', () => {
    expect(
      shouldEvaluateStaleOnComplete({
        runMode: 'INVENTORY',
        isComplete: true,
        scope: { city: 'Bengaluru', bank: 'Union Bank' }
      })
    ).toBe(true)

    expect(
      shouldEvaluateStaleOnComplete({
        runMode: 'TARGETED',
        isComplete: true,
        scope: { city: 'Bengaluru', bank: 'Union Bank' }
      })
    ).toBe(false)

    expect(
      shouldEvaluateStaleOnComplete({
        runMode: 'INVENTORY',
        isComplete: false,
        scope: { city: 'Bengaluru', bank: 'Union Bank' }
      })
    ).toBe(false)

    expect(
      shouldEvaluateStaleOnComplete({
        runMode: 'INVENTORY',
        isComplete: true,
        scope: { city: 'Bengaluru', bank: 'Union Bank', pageLimit: 5 }
      })
    ).toBe(false)

    expect(
      shouldEvaluateStaleOnComplete({
        runMode: 'INVENTORY',
        isComplete: true,
        scope: {}
      })
    ).toBe(false)
  })

  it('skips stale evaluation when a complete run discovered nothing', () => {
    const scope = { city: 'Bengaluru', bank: 'Union Bank' }
    expect(
      shouldEvaluateStaleOnComplete({
        runMode: 'INVENTORY',
        isComplete: true,
        scope,
        discoveredCount: 0
      })
    ).toBe(false)
    expect(
      shouldEvaluateStaleOnComplete({
        runMode: 'INVENTORY',
        isComplete: true,
        scope,
        discoveredCount: 3
      })
    ).toBe(true)
  })

  it('builds listing and candidate identity keys', () => {
    expect(
      sourceListingIdentityKey({
        sourceRecordId: 'BN123',
        fallbackIdentityHash: null
      })
    ).toBe('sr:BN123')

    expect(
      candidateIdentityKey({
        sourceRecordId: null,
        normalizedData: {
          identity: {
            strategy: 'FINGERPRINT',
            fallbackFingerprint: 'abc',
            fingerprintVersion: '1'
          }
        }
      })
    ).toBe('fp:abc')
  })

  it('builds scoped active listing query for the database', () => {
    const sourceId = '11111111-1111-4111-8111-111111111111'

    expect(
      buildActiveListingsInInventoryScopeWhere(sourceId, {
        city: 'Bengaluru',
        bank: 'Union Bank'
      })
    ).toEqual({
      sourceId,
      status: 'ACTIVE',
      property: {
        city: { equals: 'Bengaluru', mode: 'insensitive' }
      },
      auctions: {
        some: {
          bankName: { equals: 'Union Bank', mode: 'insensitive' }
        }
      }
    })

    expect(buildActiveListingsInInventoryScopeWhere(sourceId, {})).toEqual({
      sourceId,
      status: 'ACTIVE'
    })
  })

  it('matches listing scope case-insensitively', () => {
    expect(
      listingMatchesInventoryScope(
        {
          property: { city: 'bengaluru' },
          auctions: [{ bankName: 'union bank' }]
        },
        { city: 'Bengaluru', bank: 'Union Bank' }
      )
    ).toBe(true)

    expect(
      listingMatchesInventoryScope(
        {
          property: { city: 'Mumbai' },
          auctions: [{ bankName: 'Union Bank' }]
        },
        { city: 'Bengaluru', bank: 'Union Bank' }
      )
    ).toBe(false)
  })
})
