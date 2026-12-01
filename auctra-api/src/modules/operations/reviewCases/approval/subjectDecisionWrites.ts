import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'
import type { Prisma } from '@prisma/client'
import type { ReviewCaseSubjectDecisionBody } from '../../../../schemas/reviewCaseSubjectDecision'
import type { LoadedReviewCase } from '../reviewCaseQuery.service'
import type { ReviewCaseApprovalStepRecord } from '../../../../dao/reviewCaseApprovalStep.dao'
import {
  updateReviewCaseApprovalStepByIdAndStatus,
  updateReviewCaseApprovalSteps
} from '../../../../dao/reviewCaseApprovalStep.dao'
import { updateOpenReviewCaseByIdAndVersion } from '../../../../dao/reviewCase.dao'
import { decideReviewSubjectsByRevision } from '../../../../dao/reviewCaseSubject.dao'
import { ConflictError } from '../../../../http/errors'
import { recordAuditEvent } from '../../../audit/audit.service'
import { queuedCandidates } from '../reviewCaseEditGuard'
import { teardownCurrentApprovalCycle } from './approvalSteps.service'
import { rejectReviewCaseTransaction } from './caseOutcome.service'
import { pairSubjectReferences } from './pairApprovalEvidence'

export async function persistSubjectDecision(
  tx: Prisma.TransactionClient,
  input: Omit<ReviewCaseSubjectDecisionBody, 'subjects'> & {
    reviewCase: LoadedReviewCase
    subjects: ReviewCaseSubject[]
    /** Null when the round already ended (the other subject was sent back). */
    step: ReviewCaseApprovalStepRecord | null
    actorUserId: string
    actorIsSuperAdmin: boolean
    requestId: string
  }
) {
  const { reviewCase, step } = input
  // Rejecting either subject rejects the whole pair.
  const rejectPair = input.decision === 'REJECT'
  const affected = input.subjects.filter(
    (item) => rejectPair || item.kind === input.subjectKind
  )
  const status = input.decision === 'REJECT' ? 'REJECTED' : 'CHANGES_REQUESTED'
  const changed = await decideReviewSubjectsByRevision(tx, affected, status)
  if (changed.count !== affected.length)
    throw new ConflictError('Review subjects changed', 'VERSION_CONFLICT')
  if (step) {
    const stamped = await updateReviewCaseApprovalStepByIdAndStatus(
      tx,
      step.id,
      step.status,
      {
        status: input.decision === 'REJECT' ? 'REJECTED' : 'CANCELLED',
        decidedById: input.actorUserId,
        decidedAt: new Date(),
        reasonCode: input.reasonCode ?? null,
        reasonNote: input.reasonNote,
        version: { increment: 1 }
      }
    )
    if (stamped.count !== 1)
      throw new ConflictError('Approval step changed', 'VERSION_CONFLICT')
  }
  if (rejectPair) {
    await updateReviewCaseApprovalSteps(
      tx,
      {
        reviewCaseId: reviewCase.id,
        cycle: input.cycle,
        status: { in: ['PENDING', 'BLOCKED'] }
      },
      { status: 'CANCELLED' }
    )
    await rejectReviewCaseTransaction(tx, {
      reviewCase,
      version: input.version,
      actorUserId: input.actorUserId,
      requestId: input.requestId,
      reasonCode: input.reasonCode,
      reasonNote: input.reasonNote
    })
  } else if (step) {
    await teardownCurrentApprovalCycle(tx, {
      reviewCaseId: reviewCase.id,
      version: input.version,
      approvalCycle: input.cycle,
      queued: queuedCandidates(reviewCase.candidates),
      recrawlReset: false,
      clearFieldSelections: false
    })
  } else {
    // The cycle was already torn down; only advance the case version.
    const claimed = await updateOpenReviewCaseByIdAndVersion(
      tx,
      reviewCase.id,
      input.version,
      { version: { increment: 1 } }
    )
    if (claimed.count === 0)
      throw new ConflictError(
        'Review case version conflict',
        'VERSION_CONFLICT'
      )
  }
  await recordAuditEvent(tx, {
    actorType: 'HUMAN',
    actorUserId: input.actorUserId,
    requestId: input.requestId,
    action:
      input.decision === 'REJECT'
        ? 'REVIEW_CASE_SUBJECT_REJECTED'
        : 'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED',
    targetType: 'review_case',
    targetId: reviewCase.id,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote,
    beforeData: {
      subjects: pairSubjectReferences(input.subjects),
      subjectSnapshots: input.subjects.map((subject) => ({
        id: subject.id,
        kind: subject.kind,
        revision: subject.revision,
        contentHash: subject.contentHash,
        snapshotData: subject.snapshotData
      })),
      statuses: input.subjects.map((item) => ({
        id: item.id,
        kind: item.kind,
        status: item.status
      }))
    },
    afterData: {
      cycle: input.cycle,
      subjectKind: input.subjectKind,
      affectedSubjects: affected.map((item) => item.kind),
      status,
      decidedAsSuperAdmin: input.actorIsSuperAdmin,
      ...(step
        ? {
            stepId: step.id,
            stepVersion: step.version + 1,
            groupId: step.groupId,
            groupCode: step.group.code
          }
        : {}),
      version: input.version + 1
    }
  })
}
