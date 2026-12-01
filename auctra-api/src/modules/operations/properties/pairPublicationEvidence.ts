import type { ReviewCaseSubject } from '../../../interfaces/reviewCaseSubject.interface'
import type { ApprovalSignoff, Prisma } from '@prisma/client'
import { z } from 'zod'
import { findApproverGroups } from '../../../dao/approverGroup.dao'
import { findReviewCaseSubjectsForCycle } from '../../../dao/reviewCaseSubject.dao'
import { findReviewCaseApprovalStepsForCycle } from '../../../dao/reviewCaseApprovalStep.dao'
import {
  findApprovalSignoffs,
  findRetainedApprovals
} from '../../../dao/approvalSignoff.dao'
import { canonicalRequestHash } from '../../../shared/canonicalHash'
import { ConflictError } from '../../../http/errors'
import {
  currentPairStepIds,
  pairSubjectReferences,
  signoffApprovesKind,
  signoffForStep
} from '../reviewCases/approval/pairApprovalEvidence'
import { reviewedSubjectSchema } from '../../../schemas/reviewCasePairApproval'
import { retainedSubjectEvidence } from '../reviewCases/approval/retainedSubjectEvidence'
import { isPairedSubmissionCycle } from '../../../dao/propertyPairPublication.dao'

export const materializedPairSchema = z.object({
  propertyId: z.string().uuid(),
  sourceListingId: z.string().uuid(),
  auctionId: z.string().uuid(),
  publicationPair: z.object({
    cycle: z.number().int().positive(),
    subjects: z.object({
      property: reviewedSubjectSchema,
      auction: reviewedSubjectSchema
    }),
    catalogueHash: z.string().regex(/^[a-f0-9]{64}$/)
  })
})

export async function assertPairPublicationApproval(
  tx: Prisma.TransactionClient,
  reviewCaseId: string,
  cycle: number
) {
  const subjects = await findReviewCaseSubjectsForCycle(tx, reviewCaseId, cycle)
  if (!subjects.length) {
    if (await isPairedSubmissionCycle(tx, reviewCaseId, cycle))
      throw new ConflictError(
        'Paired approval evidence is missing',
        'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
      )
    return null
  }
  const steps = await findReviewCaseApprovalStepsForCycle(
    tx,
    reviewCaseId,
    cycle
  )
  const groups = await findApproverGroups(tx)
  const signoffs = await findApprovalSignoffs(
    tx,
    steps.map((item) => item.id)
  )
  const retained = retainedSubjectEvidence(
    subjects,
    await findRetainedApprovals(tx, reviewCaseId)
  )
  const supported = subjects.every((subject) => {
    const prior = retained.find((item) => item.subject.id === subject.id)
    if (prior)
      return (
        prior.reviewers.length === groups.length &&
        groups.every((group) =>
          prior.reviewers.some(
            (item) =>
              item.groupId === group.groupId && item.level === group.level
          )
        )
      )
    return hasDirectSubjectSignoffs(subject.kind, cycle, steps, signoffs)
  })
  if (
    !supported ||
    subjects.length !== 2 ||
    subjects.some(
      (item) =>
        item.status !== 'APPROVED' ||
        canonicalRequestHash(item.snapshotData) !== item.contentHash
    ) ||
    !steps.length ||
    steps.length !== groups.length ||
    groups.some(
      (group) =>
        group.group.status !== 'ACTIVE' ||
        !steps.some(
          (step) => step.groupId === group.groupId && step.level === group.level
        )
    ) ||
    currentPairStepIds(steps, subjects, signoffs).length !== steps.length
  )
    throw new ConflictError(
      'Both subjects require current verified approvals before publication',
      'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
    )
  return pairSubjectReferences(subjects)
}

function hasDirectSubjectSignoffs(
  kind: ReviewCaseSubject['kind'],
  cycle: number,
  steps: Awaited<ReturnType<typeof findReviewCaseApprovalStepsForCycle>>,
  signoffs: ApprovalSignoff[]
) {
  return steps.every(
    (step) =>
      Boolean(step.decidedById && step.decidedAt) &&
      step.cycle === cycle &&
      signoffApprovesKind(signoffForStep(signoffs, step), kind)
  )
}
