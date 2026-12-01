import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { reviewCaseSubjectDecisionSchema } from '../../../src/schemas/reviewCaseSubjectDecision'

function request() {
  return {
    version: 1,
    cycle: 1,
    candidateVersions: [{ candidateId: randomUUID(), version: 1 }],
    subjects: {
      property: { id: randomUUID(), revision: 1, contentHash: 'a'.repeat(64) },
      auction: { id: randomUUID(), revision: 1, contentHash: 'b'.repeat(64) }
    },
    subjectKind: 'AUCTION',
    decision: 'REQUEST_CHANGES',
    reasonNote: 'Correct auction dates'
  }
}
describe('scoped subject decision request', () => {
  it.each(['PROPERTY', 'AUCTION'])(
    'accepts a reasoned return or rejection for %s',
    (subjectKind) => {
      for (const decision of ['REQUEST_CHANGES', 'REJECT'])
        expect(
          reviewCaseSubjectDecisionSchema.safeParse({
            ...request(),
            subjectKind,
            decision
          }).success
        ).toBe(true)
    }
  )
  it.each([
    { reasonNote: undefined },
    { reasonNote: '' },
    { reasonNote: '   ' },
    { reasonNote: 'x'.repeat(501) },
    { decision: 'APPROVE' },
    { decision: 'CANCEL' },
    { subjectKind: 'PAIR' },
    { version: 0 },
    { cycle: 0 },
    { version: '1' },
    { candidateVersions: [] },
    { candidateVersions: [{ candidateId: 'bad-id', version: 1 }] },
    { subjects: null },
    { publish: true },
    { corrections: {} },
    { propertyId: randomUUID() },
    { reasonCode: 'OTHER_CODE' }
  ])('rejects malformed or unrelated decision fields: %j', (change) => {
    expect(
      reviewCaseSubjectDecisionSchema.safeParse({ ...request(), ...change })
        .success
    ).toBe(false)
  })
  it('keeps duplicate candidate and subject checks from the shared context schema', () => {
    const value = request()
    value.candidateVersions.push(value.candidateVersions[0]!)
    expect(reviewCaseSubjectDecisionSchema.safeParse(value).success).toBe(false)
    const other = request()
    other.subjects.auction = other.subjects.property
    expect(reviewCaseSubjectDecisionSchema.safeParse(other).success).toBe(false)
  })
  it('normalizes the reason without accepting an empty note', () => {
    expect(
      reviewCaseSubjectDecisionSchema.parse({
        ...request(),
        reasonNote: '  Fix reserve price  '
      }).reasonNote
    ).toBe('Fix reserve price')
  })
})
