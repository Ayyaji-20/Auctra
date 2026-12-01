import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { reviewCasePairSubmitSchema } from '../../../src/schemas/reviewCasePairSubmit'

function request() {
  return {
    version: 1,
    cycle: 0,
    candidateVersions: [{ candidateId: randomUUID(), version: 1 }],
    subjects: {
      property: { id: null, revision: null, contentHash: null },
      auction: { id: null, revision: null, contentHash: null }
    }
  }
}
describe('paired submission request', () => {
  it('requires explicit unknown subject markers for initial submission', () => {
    expect(reviewCasePairSubmitSchema.safeParse(request()).success).toBe(true)
  })
  it('accepts fully versioned prior subjects for resubmission', () => {
    expect(
      reviewCasePairSubmitSchema.safeParse({
        ...request(),
        cycle: 2,
        subjects: {
          property: {
            id: randomUUID(),
            revision: 3,
            contentHash: 'a'.repeat(64)
          },
          auction: {
            id: randomUUID(),
            revision: 1,
            contentHash: 'b'.repeat(64)
          }
        }
      }).success
    ).toBe(true)
  })
  it.each([
    { version: 0 },
    { version: '1' },
    { cycle: -1 },
    { candidateVersions: [] },
    { candidateVersions: 'ids' },
    { subjects: {} },
    { subjects: null },
    { subjects: { property: null, auction: null } },
    { publish: true },
    { approve: true },
    { decision: 'APPROVE' },
    { reasonNote: 'x'.repeat(501) }
  ])('rejects malformed or unrelated fields: %j', (change) => {
    expect(
      reviewCasePairSubmitSchema.safeParse({ ...request(), ...change }).success
    ).toBe(false)
  })
  it.each([
    { id: randomUUID(), revision: null, contentHash: null },
    { id: null, revision: 1, contentHash: null },
    { id: randomUUID(), revision: 0, contentHash: 'a'.repeat(64) },
    { id: randomUUID(), revision: 1, contentHash: 'bad' }
  ])('rejects partial or malformed previous evidence: %j', (property) => {
    const value = request()
    expect(
      reviewCasePairSubmitSchema.safeParse({
        ...value,
        subjects: { ...value.subjects, property }
      }).success
    ).toBe(false)
  })
  it('rejects repeated candidate and subject IDs', () => {
    const value = request()
    value.candidateVersions.push(value.candidateVersions[0]!)
    expect(reviewCasePairSubmitSchema.safeParse(value).success).toBe(false)
    const subject = {
      id: randomUUID(),
      revision: 1,
      contentHash: 'a'.repeat(64)
    }
    expect(
      reviewCasePairSubmitSchema.safeParse({
        ...request(),
        subjects: { property: subject, auction: subject }
      }).success
    ).toBe(false)
  })
})
