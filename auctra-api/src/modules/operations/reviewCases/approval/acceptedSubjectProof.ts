import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'
import type { Prisma } from '@prisma/client'
import type { ApproverGroupRecord } from '../../../../dao/approverGroup.dao'
import {
  findAcceptedReviewSubject,
  findReviewCaseSubjectsForCycle
} from '../../../../dao/reviewCaseSubject.dao'
import { findReviewCaseApprovalStepsForCycle } from '../../../../dao/reviewCaseApprovalStep.dao'
import {
  findApprovalSignoffs,
  findRetainedApprovals
} from '../../../../dao/approvalSignoff.dao'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'
import {
  currentPairStepIds,
  signoffApprovesKind,
  signoffForStep
} from './pairApprovalEvidence'
import {
  retainedSubjectEvidence,
  type RetainedReviewers
} from './retainedSubjectEvidence'

type AcceptedSubjectProof = {
  source: ReviewCaseSubject
  reviewers: RetainedReviewers
}

export async function acceptedSubjectProof(
  tx: Prisma.TransactionClient,
  input: {
    canonicalPropertyId: string | null
    kind: ReviewCaseSubject['kind']
    subjectKey: string
    contentHash: string
    previous?: ReviewCaseSubject
    groups: ApproverGroupRecord[]
  }
): Promise<AcceptedSubjectProof | null> {
  if (
    !input.canonicalPropertyId ||
    ['CHANGES_REQUESTED', 'REJECTED'].includes(input.previous?.status ?? '')
  )
    return null
  const source = await findAcceptedReviewSubject(tx, {
    ...input,
    canonicalPropertyId: input.canonicalPropertyId
  })
  if (!source || source.cycle !== source.reviewCase.approvalCycle) return null
  const subjects = await findReviewCaseSubjectsForCycle(
    tx,
    source.reviewCaseId,
    source.cycle
  )
  if (
    subjects.length !== 2 ||
    subjects.some(
      (item) =>
        item.status !== 'APPROVED' ||
        canonicalRequestHash(item.snapshotData) !== item.contentHash
    )
  )
    return null
  const steps = await findReviewCaseApprovalStepsForCycle(
    tx,
    source.reviewCaseId,
    source.cycle
  )
  if (
    steps.length !== input.groups.length ||
    steps.some(
      (step) =>
        !input.groups.some(
          (group) =>
            group.groupId === step.groupId && group.level === step.level
        )
    )
  )
    return null
  const signoffs = await findApprovalSignoffs(
    tx,
    steps.map((item) => item.id)
  )
  if (currentPairStepIds(steps, subjects, signoffs).length !== steps.length)
    return null
  const retained = retainedSubjectEvidence(
    subjects,
    await findRetainedApprovals(tx, source.reviewCaseId)
  ).find((item) => item.kind === input.kind && item.subject.id === source.id)
  if (retained) {
    if (
      retained.reviewers.length !== input.groups.length ||
      input.groups.some(
        (group) =>
          !retained.reviewers.some(
            (item) =>
              item.groupId === group.groupId && item.level === group.level
          )
      )
    )
      return null
    return { source, reviewers: retained.reviewers }
  }
  if (
    steps.some(
      (step) => !signoffApprovesKind(signoffForStep(signoffs, step), input.kind)
    )
  )
    return null
  if (steps.some((item) => !item.decidedById || !item.decidedAt)) return null
  return {
    source,
    reviewers: steps.map((item) => ({
      groupId: item.groupId,
      level: item.level,
      actorUserId: item.decidedById!,
      decidedAt: item.decidedAt!.toISOString(),
      sourceStepId: item.id
    }))
  }
}
