import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { reviewCaseWorkspaceSaveSchema } from '../../../src/schemas/reviewCaseWorkspaceSave'

function body() {
  return {
    version: 2,
    cycle: 1,
    candidateId: randomUUID(),
    candidateVersion: 2,
    subjectKind: 'PROPERTY',
    subjectId: randomUUID(),
    subjectRevision: 1,
    corrections: { property: { title: 'Corrected title' } },
    reasonCode: 'DATA_FIX'
  }
}

describe('workspace Save request', () => {
  it('accepts explicit versions and corrections for one subject', () => {
    expect(reviewCaseWorkspaceSaveSchema.safeParse(body()).success).toBe(true)
    expect(
      reviewCaseWorkspaceSaveSchema.safeParse({
        ...body(),
        subjectKind: 'AUCTION',
        corrections: {
          auction: { emdAmount: { amount: '1000', currency: 'INR' } }
        }
      }).success
    ).toBe(true)
  })

  it('accepts explicitly unknown legacy evidence without inventing an identity', () => {
    expect(
      reviewCaseWorkspaceSaveSchema.safeParse({
        ...body(),
        subjectId: null,
        subjectRevision: null
      }).success
    ).toBe(true)
  })

  it.each([
    { version: 0 },
    { candidateVersion: -1 },
    { cycle: -1 },
    { subjectRevision: 0 },
    { candidateId: 'not-an-id' },
    { subjectId: 'not-an-id' },
    { subjectId: null },
    { subjectRevision: null },
    { subjectId: undefined },
    { subjectRevision: undefined },
    { cycle: undefined },
    { corrections: { auction: { bankName: 'Wrong scope' } } },
    {
      corrections: {
        property: { title: 'Title' },
        auction: { bankName: 'Bank' }
      }
    },
    { corrections: { assetClass: 'VEHICLE' } },
    { corrections: { property: { unrecognized: 'field' } } },
    { corrections: { property: { rooms: -1 } } },
    { approve: true },
    { decision: 'APPROVE' }
  ])('rejects malformed or unrelated Save data: %j', (patch) => {
    expect(
      reviewCaseWorkspaceSaveSchema.safeParse({ ...body(), ...patch }).success
    ).toBe(false)
  })
})
