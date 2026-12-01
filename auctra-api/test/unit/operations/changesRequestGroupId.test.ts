import { describe, expect, it } from 'vitest'
import { changesRequestGroupId } from '../../../src/modules/operations/reviewCases/approval/approvalSteps.service'

const steps = [
  { status: 'PENDING' as const, level: 1, groupId: 'legal' },
  { status: 'PENDING' as const, level: 1, groupId: 'bank' },
  { status: 'PENDING' as const, level: 1, groupId: 'finance' }
]

describe('changesRequestGroupId', () => {
  it('keeps an explicit group', () => {
    expect(changesRequestGroupId(steps, [], 'bank', true)).toBe('bank')
  })

  it('picks the earliest pending group when a super admin names none', () => {
    expect(changesRequestGroupId(steps, [], undefined, true)).toBe('bank')
  })

  it('leaves a single pending group unnamed', () => {
    expect(
      changesRequestGroupId(
        [{ status: 'PENDING', level: 1, groupId: 'finance' }],
        ['finance'],
        undefined,
        false
      )
    ).toBeUndefined()
  })

  it('only chooses among groups the actor belongs to', () => {
    expect(
      changesRequestGroupId(steps, ['legal', 'finance'], undefined, false)
    ).toBe('finance')
  })
})
