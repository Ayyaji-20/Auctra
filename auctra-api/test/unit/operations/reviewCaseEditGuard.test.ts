import { describe, expect, it } from 'vitest'
import { ConflictError } from '../../../src/http/errors'
import {
  assertCandidateEditable,
  assertReviewCaseEditsAllowed
} from '../../../src/modules/operations/reviewCases/reviewCaseEditGuard'

function expectConflict(run: () => void, code: string) {
  try {
    run()
    throw new Error('expected ConflictError')
  } catch (error) {
    expect(error).toBeInstanceOf(ConflictError)
    expect((error as ConflictError).code).toBe(code)
  }
}

describe('assertCandidateEditable', () => {
  it('lets a steward edit a draft', () => {
    expect(() =>
      assertCandidateEditable('DRAFT', { canReview: true })
    ).not.toThrow()
  })

  it('blocks a steward while approval is pending', () => {
    expectConflict(
      () => assertCandidateEditable('PENDING_APPROVAL', { canReview: true }),
      'REVIEW_CASE_APPROVAL_IN_PROGRESS'
    )
  })

  it('lets an approver edit while approval is pending', () => {
    expect(() =>
      assertCandidateEditable('PENDING_APPROVAL', { canApprove: true })
    ).not.toThrow()
  })

  it('blocks a correction after the case is signed off for publish', () => {
    expectConflict(
      () =>
        assertCandidateEditable(
          'PENDING_APPROVAL',
          { canApprove: true },
          new Date('2026-08-17T00:00:00Z')
        ),
      'REVIEW_CASE_AWAITING_PUBLISH'
    )
  })

  it('blocks an approver-only actor before submit', () => {
    expectConflict(
      () => assertCandidateEditable('DRAFT', { canApprove: true }),
      'CANDIDATE_STATE_CONFLICT'
    )
  })
})

describe('assertReviewCaseEditsAllowed', () => {
  const pending = {
    submittedForApprovalAt: new Date('2026-08-16T00:00:00Z'),
    approvalCycle: 1,
    approvalSteps: [{ cycle: 1, status: 'APPROVED' }]
  }
  const draft = {
    submittedForApprovalAt: null,
    approvalCycle: 0,
    approvalSteps: [] as Array<{ cycle: number; status: string }>
  }

  it('blocks steward edits on a pending case', () => {
    expectConflict(
      () => assertReviewCaseEditsAllowed(pending, { canReview: true }),
      'REVIEW_CASE_APPROVAL_IN_PROGRESS'
    )
  })

  it('allows approver edits on a pending case', () => {
    expect(() =>
      assertReviewCaseEditsAllowed(pending, { canApprove: true })
    ).not.toThrow()
  })

  it('allows steward edits on a draft case', () => {
    expect(() =>
      assertReviewCaseEditsAllowed(draft, { canReview: true })
    ).not.toThrow()
  })

  it('blocks edits after the case is signed off for publish', () => {
    expectConflict(
      () =>
        assertReviewCaseEditsAllowed(
          { ...pending, awaitingPublishAt: new Date('2026-08-17T00:00:00Z') },
          { canApprove: true }
        ),
      'REVIEW_CASE_AWAITING_PUBLISH'
    )
  })
})
