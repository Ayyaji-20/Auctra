import { describe, expect, it } from 'vitest'
import { resolveObservationResolution } from '../../../src/modules/catalogue/sourceListingObservation.service'

describe('resolveObservationResolution', () => {
  it('returns NEW_UNLINKED when no listing match', () => {
    expect(
      resolveObservationResolution({
        linkage: 'NO_MATCH',
        reactivated: false,
        meaningfulChange: false
      })
    ).toBe('NEW_UNLINKED')
  })

  it('returns REACTIVATED when listing was archived or stale', () => {
    expect(
      resolveObservationResolution({
        linkage: 'LINKED',
        reactivated: true,
        meaningfulChange: false
      })
    ).toBe('REACTIVATED')
  })

  it('returns EXISTING_CHANGED when hashes differ', () => {
    expect(
      resolveObservationResolution({
        linkage: 'LINKED',
        reactivated: false,
        meaningfulChange: true
      })
    ).toBe('EXISTING_CHANGED')
  })

  it('returns EXISTING_UNCHANGED for exact repeat on active listing', () => {
    expect(
      resolveObservationResolution({
        linkage: 'LINKED',
        reactivated: false,
        meaningfulChange: false
      })
    ).toBe('EXISTING_UNCHANGED')
  })
})
