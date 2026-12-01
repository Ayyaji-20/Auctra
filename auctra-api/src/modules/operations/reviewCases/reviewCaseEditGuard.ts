import type { CandidateStatus } from '@prisma/client'
import { ConflictError } from '../../../http/errors'
import type { ReviewCaseSubjectKind } from '../../../interfaces/reviewCaseSubject.interface'

export type ReviewEditCapabilities = {
  canReview?: boolean
  canApprove?: boolean
}

export function queuedCandidates<
  T extends { queueDisposition: string; status: CandidateStatus }
>(candidates: T[]): T[] {
  return candidates.filter(
    (candidate) => candidate.queueDisposition === 'QUEUE'
  )
}

const LIVE_APPROVAL_STEP = new Set(['PENDING', 'BLOCKED', 'APPROVED'])

/** Approval is in progress only for the current cycle, not from candidate status. */
export function approvalCycleIsInProgress(reviewCase: {
  submittedForApprovalAt: Date | null
  approvalCycle: number
  approvalSteps: Array<{ cycle: number; status: string }>
}): boolean {
  if (reviewCase.submittedForApprovalAt) {
    return true
  }
  return reviewCase.approvalSteps.some(
    (step) =>
      step.cycle === reviewCase.approvalCycle &&
      LIVE_APPROVAL_STEP.has(step.status)
  )
}

/**
 * Subjects sent back for changes in the current cycle. Only a round that has
 * ended (nothing live) counts as returned.
 */
export function returnedSubjectKinds(
  reviewCase: Parameters<typeof approvalCycleIsInProgress>[0],
  subjects: Array<{
    cycle: number
    kind: ReviewCaseSubjectKind
    status: string
  }>
): ReviewCaseSubjectKind[] {
  if (approvalCycleIsInProgress(reviewCase)) return []
  return subjects
    .filter(
      (subject) =>
        subject.cycle === reviewCase.approvalCycle &&
        subject.status === 'CHANGES_REQUESTED'
    )
    .map((subject) => subject.kind)
}

export function assertReviewCaseEditsAllowed(
  reviewCase: {
    submittedForApprovalAt: Date | null
    approvalCycle: number
    awaitingPublishAt?: Date | null
    approvalSteps: Array<{ cycle: number; status: string }>
  },
  capabilities: ReviewEditCapabilities = {}
): void {
  if (reviewCase.awaitingPublishAt) {
    throw new ConflictError(
      'Review case cannot be edited while awaiting publish',
      'REVIEW_CASE_AWAITING_PUBLISH'
    )
  }
  const inProgress = approvalCycleIsInProgress(reviewCase)
  if (inProgress) {
    if (!capabilities.canApprove) {
      throw new ConflictError(
        'Review case cannot be edited while approval is in progress',
        'REVIEW_CASE_APPROVAL_IN_PROGRESS'
      )
    }
    return
  }
  if (!capabilities.canReview) {
    throw new ConflictError(
      'Review case cannot be edited in its current state',
      'REVIEW_CASE_STATE_CONFLICT'
    )
  }
}

export function assertCandidateEditable(
  status: CandidateStatus,
  capabilities: ReviewEditCapabilities = {},
  awaitingPublishAt?: Date | null
): void {
  if (awaitingPublishAt) {
    throw new ConflictError(
      'Review case cannot be edited while awaiting publish',
      'REVIEW_CASE_AWAITING_PUBLISH'
    )
  }
  if (status === 'PENDING_APPROVAL') {
    if (!capabilities.canApprove) {
      throw new ConflictError(
        'Candidate cannot be edited while approval is in progress',
        'REVIEW_CASE_APPROVAL_IN_PROGRESS'
      )
    }
    return
  }
  if (!capabilities.canReview) {
    throw new ConflictError(
      'Candidate cannot be edited in its current state',
      'CANDIDATE_STATE_CONFLICT'
    )
  }
}
