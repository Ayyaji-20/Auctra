import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { reviewCasePairApprovalSchema } from '../../../src/schemas/reviewCasePairApproval'

function request() {
  return {
    version: 1,
    cycle: 1,
    candidateVersions: [{ candidateId: randomUUID(), version: 1 }],
    subjects: {
      property: { id: randomUUID(), revision: 1, contentHash: 'a'.repeat(64) },
      auction: { id: randomUUID(), revision: 1, contentHash: 'b'.repeat(64) }
    }
  }
}

describe('paired approval request', () => {
  it('accepts a versioned pair without mutation or publication flags', () => {
    expect(reviewCasePairApprovalSchema.safeParse(request()).success).toBe(true)
  })
  it.each([
    { version: 0 },
    { version: '1' },
    { cycle: 0 },
    { cycle: -1 },
    { candidateVersions: [] },
    { candidateVersions: 'ids' },
    { candidateVersions: [{ candidateId: randomUUID(), version: 0 }] },
    { subjects: null },
    { subjects: [] },
    { decision: 'REJECT' },
    { publish: true },
    { corrections: {} },
    { propertyId: randomUUID() },
    { reasonCode: 'invalid' },
    { reasonNote: 'x'.repeat(501) }
  ])('rejects malformed or unrelated fields: %j', (change) => {
    expect(
      reviewCasePairApprovalSchema.safeParse({ ...request(), ...change })
        .success
    ).toBe(false)
  })
  it('rejects duplicate candidates and the same subject used twice', () => {
    const value = request()
    value.candidateVersions.push(value.candidateVersions[0]!)
    expect(reviewCasePairApprovalSchema.safeParse(value).success).toBe(false)
    const other = request()
    other.subjects.auction = other.subjects.property
    expect(reviewCasePairApprovalSchema.safeParse(other).success).toBe(false)
  })
  it.each([
    { revision: 0 },
    { revision: '1' },
    { id: '' },
    { contentHash: 'a' },
    { contentHash: 'A'.repeat(64) },
    { approved: true }
  ])('rejects malformed reviewed subject: %j', (change) => {
    const value = request()
    expect(
      reviewCasePairApprovalSchema.safeParse({
        ...value,
        subjects: {
          ...value.subjects,
          auction: { ...value.subjects.auction, ...change }
        }
      }).success
    ).toBe(false)
  })
})
