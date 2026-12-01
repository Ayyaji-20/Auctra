import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'
import type { Prisma } from '@prisma/client'
import { ConflictError } from '../../../../http/errors'
import {
  updateReviewCaseApprovalStepByIdAndStatus,
  type ReviewCaseApprovalStepRecord
} from '../../../../dao/reviewCaseApprovalStep.dao'
import { approvePendingPairSubjects } from '../../../../dao/reviewCaseSubject.dao'
import { recordAuditEvent } from '../../../audit/audit.service'
import { createApprovalSignoffs } from '../../../../dao/approvalSignoff.dao'
import {
  pairSubjectReferences,
  signoffSubjectColumns
} from './pairApprovalEvidence'

export async function reopenStalePairSteps(
  tx: Prisma.TransactionClient,
  steps: ReviewCaseApprovalStepRecord[],
  selected: ReviewCaseApprovalStepRecord[]
) {
  for (const selectedStep of selected) {
    if (
      steps.find((item) => item.id === selectedStep.id)!.status !== 'APPROVED'
    )
      continue
    const reopened = await updateReviewCaseApprovalStepByIdAndStatus(
      tx,
      selectedStep.id,
      'APPROVED',
      { status: 'PENDING' }
    )
    if (reopened.count !== 1)
      throw new ConflictError('Approval step changed', 'VERSION_CONFLICT')
  }
}

export async function recordPairSignoffs(
  tx: Prisma.TransactionClient,
  input: {
    reviewCaseId: string
    cycle: number
    actorUserId: string
    requestId: string
    reasonCode?: string
    reasonNote?: string
    subjects: ReviewCaseSubject[]
    steps: ReviewCaseApprovalStepRecord[]
    selected: ReviewCaseApprovalStepRecord[]
  }
) {
  const pending = input.subjects
    .filter((item) => item.status === 'PENDING')
    .map((item) => item.kind)
  await createApprovalSignoffs(
    tx,
    input.selected.map((selectedStep) => ({
      reviewCaseId: input.reviewCaseId,
      stepId: selectedStep.id,
      cycle: input.cycle,
      stepVersion: selectedStep.version + 1,
      kind: 'APPROVED',
      approvesProperty: pending.includes('PROPERTY'),
      approvesAuction: pending.includes('AUCTION'),
      actorUserId: input.actorUserId,
      ...signoffSubjectColumns(input.subjects)
    }))
  )
  for (const selectedStep of input.selected) {
    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      requestId: input.requestId,
      action: 'REVIEW_CASE_PAIR_STEP_APPROVED',
      targetType: 'review_case_approval_step',
      targetId: selectedStep.id,
      reasonCode: input.reasonCode,
      reasonNote: input.reasonNote,
      afterData: {
        reviewCaseId: input.reviewCaseId,
        cycle: input.cycle,
        stepVersion: selectedStep.version + 1,
        approvedSubjectKinds: pending,
        subjects: pairSubjectReferences(input.subjects)
      }
    })
  }
  if (
    !input.steps.every(
      (item) =>
        item.status === 'APPROVED' ||
        input.selected.some((chosen) => chosen.id === item.id)
    )
  )
    return
  const updated = await approvePendingPairSubjects(
    tx,
    input.reviewCaseId,
    input.cycle,
    input.subjects.filter((item) => item.status === 'PENDING')
  )
  if (
    updated.count !==
    input.subjects.filter((item) => item.status === 'PENDING').length
  )
    throw new ConflictError('Review subjects changed', 'VERSION_CONFLICT')
}
