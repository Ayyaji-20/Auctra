import { describe, expect, it } from 'vitest'
import { getOperationsReferenceData } from '../../../src/modules/operations/referenceData.service'

describe('operations reference-data completeness', () => {
  it('exposes enums the admin UI must not hardcode', () => {
    const data = getOperationsReferenceData()
    expect(data.caseTypes.map((o) => o.code)).toContain('CREATE')
    expect(data.websiteStates.map((o) => o.code)).toContain('PUBLISHED')
    expect(data.decisionReasonCodes.map((o) => o.code)).toContain(
      'DUPLICATE_REJECTED'
    )
    expect(data.unpublishReasonCodes.map((o) => o.code)).toContain(
      'OPERATOR_DECISION'
    )
    expect(data.states.length).toBeGreaterThan(20)
    expect(data.possessionStatuses.map((o) => o.code)).toEqual([
      'Physical',
      'Symbolic'
    ])
    expect(data.ownershipTypes.map((o) => o.code)).toContain('Freehold')
  })
})
