import type { Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import type { ReviewCasePairApprovalBody } from '../../../../schemas/reviewCasePairApproval'
import { ConflictError, ForbiddenError } from '../../../../http/errors'
import { findReviewCaseSubjectsForCycle } from '../../../../dao/reviewCaseSubject.dao'
import {
  updateOpenReviewCaseByIdAndVersion,
  lockReviewCaseForApproval
} from '../../../../dao/reviewCase.dao'
import { assertRecordMaterializable } from '../../../catalogue/catalogueCompleteness'
import { loadReviewCaseWithClient } from '../reviewCaseQuery.service'
import {
  assertOpenReviewCase,
  assertConflictFreeUnion,
  buildValidatedMergedRecord,
  selectQueuedPrimaryCandidate
} from '../reviewCaseRules'
import { assembleReviewCaseUnionState } from '../reviewCaseViewModel.service'
import { syncReviewCaseSearchIndex } from '../search/reviewCaseSearchSync'
import { syncCatalogueWorkflow } from '../../catalogue/catalogueWorkflowIndex'
import { approveReviewCaseStepTransaction } from './approvalSteps.service'
import { completeApprovedReviewCase } from './approvalSteps.service'
import { findRetainedApprovals } from '../../../../dao/approvalSignoff.dao'
import { retainedSubjectEvidence } from './retainedSubjectEvidence'
import { resolvePairActorStep } from './pairApprovalContext'
import { currentReviewSubjectSnapshots } from './reviewSubjectSnapshots'
import { assertPairCandidates, assertPairSubjects } from './pairApprovalRules'
import { getReviewCaseApprovalWorkspace } from './reviewCaseApprovalWorkspace.service'
import { reopenStalePairSteps, recordPairSignoffs } from './pairApprovalWrites'

type PairApprovalInput = ReviewCasePairApprovalBody & {
  reviewCaseId: string
  requestId: string
  actor: {
    userId: string
    canReview: boolean
    canApprove: boolean
    isSuperAdmin: boolean
  }
}

async function approvePairTransaction(
  tx: Prisma.TransactionClient,
  input: PairApprovalInput
) {
  await lockReviewCaseForApproval(tx, input.reviewCaseId)
  const reviewCase = await loadReviewCaseWithClient(tx, input.reviewCaseId)
  assertOpenReviewCase(reviewCase, input.version)
  if (reviewCase.approvalCycle !== input.cycle || reviewCase.awaitingPublishAt)
    throw new ConflictError(
      'Approval cycle changed or already completed',
      'VERSION_CONFLICT'
    )
  assertPairCandidates(reviewCase, input)
  const subjects = await findReviewCaseSubjectsForCycle(
    tx,
    reviewCase.id,
    input.cycle
  )
  const { mergedDraft, union } = await assembleReviewCaseUnionState(
    tx,
    reviewCase
  )
  assertConflictFreeUnion(union.conflicts)
  const record = buildValidatedMergedRecord(
    selectQueuedPrimaryCandidate(reviewCase.candidates).rawData,
    mergedDraft
  )
  assertRecordMaterializable(record)
  assertPairSubjects(
    subjects,
    input,
    await currentReviewSubjectSnapshots(tx, reviewCase, mergedDraft),
    {
      approvedSubjectIds: retainedSubjectEvidence(
        subjects,
        await findRetainedApprovals(tx, reviewCase.id)
      ).map((item) => item.subject.id)
    }
  )
  const { steps, effectiveSteps, step, fullyReviewed } =
    await resolvePairActorStep(tx, subjects, input)
  const claimed = await updateOpenReviewCaseByIdAndVersion(
    tx,
    reviewCase.id,
    input.version,
    { version: { increment: 1 } }
  )
  if (claimed.count !== 1)
    throw new ConflictError('Review case version conflict', 'VERSION_CONFLICT')
  if (fullyReviewed) {
    return completeApprovedReviewCase(tx, {
      reviewCase: { ...reviewCase, version: reviewCase.version + 1 },
      decision: { reasonCode: input.reasonCode, reasonNote: input.reasonNote },
      actorUserId: input.actor.userId,
      requestId: input.requestId,
      deferIfLive: true
    })
  }
  const selected = effectiveSteps.filter((item) =>
    input.actor.isSuperAdmin
      ? ['PENDING', 'BLOCKED'].includes(item.status)
      : item.id === step.id
  )
  await reopenStalePairSteps(tx, steps, selected)
  const propertyId = await approveReviewCaseStepTransaction(tx, {
    reviewCase: { ...reviewCase, version: reviewCase.version + 1 },
    steps: effectiveSteps,
    step,
    actorUserId: input.actor.userId,
    requestId: input.requestId,
    decision: {
      decision: 'APPROVE',
      version: reviewCase.version + 1,
      reasonCode: input.reasonCode,
      reasonNote: input.reasonNote
    },
    isSuperAdmin: input.actor.isSuperAdmin
  })
  await recordPairSignoffs(tx, {
    reviewCaseId: reviewCase.id,
    cycle: input.cycle,
    actorUserId: input.actor.userId,
    requestId: input.requestId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote,
    subjects,
    steps: effectiveSteps,
    selected
  })
  return propertyId
}

export async function approveReviewCasePair(
  fastify: FastifyInstance,
  input: PairApprovalInput
) {
  if (!input.actor.canApprove)
    throw new ForbiddenError('Insufficient permissions', 'FORBIDDEN')
  const propertyId = await fastify.prisma.$transaction((tx) =>
    approvePairTransaction(tx, input)
  )
  if (propertyId) {
    await syncCatalogueWorkflow(fastify, { propertyId: propertyId })
  }
  await syncReviewCaseSearchIndex(fastify, input.reviewCaseId, 'upsert')
  return getReviewCaseApprovalWorkspace(
    fastify,
    input.reviewCaseId,
    input.actor
  )
}
