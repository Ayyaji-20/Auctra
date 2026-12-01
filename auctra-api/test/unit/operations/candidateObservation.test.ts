import { describe, expect, it } from 'vitest'
import { deriveObservationResolution } from '../../../src/modules/operations/candidates/candidateObservation'

describe('deriveObservationResolution', () => {
  it('prefers the stored column over audit fallbacks', () => {
    expect(
      deriveObservationResolution({
        storedResolution: 'NEW_BOOTSTRAPPED',
        linkage: 'LINKED',
        changeFlags: { identityChanged: false, contentChanged: false },
        status: 'DRAFT',
        candidateAuditResolution: 'EXISTING_CHANGED',
        listingAuditResolution: null
      })
    ).toBe('NEW_BOOTSTRAPPED')
  })

  it('falls back to audit resolution when the column is empty', () => {
    expect(
      deriveObservationResolution({
        storedResolution: null,
        linkage: 'LINKED',
        changeFlags: { identityChanged: true, contentChanged: true },
        status: 'DRAFT',
        candidateAuditResolution: null,
        listingAuditResolution: 'EXISTING_CHANGED'
      })
    ).toBe('EXISTING_CHANGED')
  })
})
