import type { FastifyInstance } from 'fastify'
import type { ReviewCaseSubjectDecisionBody } from '../../../../schemas/reviewCaseSubjectDecision'
import { ConflictError, ForbiddenError } from '../../../../http/errors'
import { lockReviewCaseForApproval } from '../../../../dao/reviewCase.dao'
import { findReviewCaseSubjectsForCycle } from '../../../../dao/reviewCaseSubject.dao'
import { findReviewCaseApprovalStepsForCycle } from '../../../../dao/reviewCaseApprovalStep.dao'
import { findActiveGroupsForUser } from '../../../../dao/userGroupMember.dao'
import { loadReviewCaseWithClient } from '../reviewCaseQuery.service'
import { assertOpenReviewCase } from '../reviewCaseRules'
import { assembleReviewCaseUnionState } from '../reviewCaseViewModel.service'
import { syncReviewCaseSearchIndex } from '../search/reviewCaseSearchSync'
import { assertPairCandidates, assertPairSubjects } from './pairApprovalRules'
import { resolvePairActorStep } from './pairApprovalContext'
import { currentReviewSubjectSnapshots } from './reviewSubjectSnapshots'
import { persistSubjectDecision } from './subjectDecisionWrites'
import { getReviewCaseApprovalWorkspace } from './reviewCaseApprovalWorkspace.service'
import { findRetainedApprovals } from '../../../../dao/approvalSignoff.dao'
import { retainedSubjectEvidence } from './retainedSubjectEvidence'
import { returnedSubjectKinds } from '../reviewCaseEditGuard'

type SubjectDecisionInput = ReviewCaseSubjectDecisionBody & {
  reviewCaseId: string
  requestId: string
  actor: {
    userId: string
    canReview: boolean
    canApprove: boolean
    isSuperAdmin: boolean
  }
}

export async function decideReviewCaseSubject(
  fastify: FastifyInstance,
  input: SubjectDecisionInput
) {
  if (!input.actor.canApprove)
    throw new ForbiddenError('Insufficient permissions', 'FORBIDDEN')
  await fastify.prisma.$transaction(async (tx) => {
    await lockReviewCaseForApproval(tx, input.reviewCaseId)
    const reviewCase = await loadReviewCaseWithClient(tx, input.reviewCaseId)
    assertOpenReviewCase(reviewCase, input.version)
    if (
      reviewCase.approvalCycle !== input.cycle ||
      reviewCase.awaitingPublishAt
    )
      throw new ConflictError(
        'Approval cycle changed or already completed',
        'VERSION_CONFLICT'
      )
    const subjects = await findReviewCaseSubjectsForCycle(
      tx,
      reviewCase.id,
      input.cycle
    )
    // After a request-changes decision the round has ended (no live approval
    // steps, candidates back to DRAFT). The other subject can still be decided.
    const returnedRound = returnedSubjectKinds(reviewCase, subjects).length > 0
    assertPairCandidates(reviewCase, input, {
      allowAdditionalAuctions: true,
      returnedRound
    })
    const target = subjects.find((item) => item.kind === input.subjectKind)
    if (returnedRound && target?.status !== 'PENDING')
      throw new ConflictError(
        'Review subject is not pending',
        'REVIEW_CASE_SUBJECT_NOT_PENDING'
      )
    const { mergedDraft } = await assembleReviewCaseUnionState(tx, reviewCase)
    // Rejecting either subject rejects the whole pair.
    const rejectPair = input.decision === 'REJECT'
    const targetKind = input.subjectKind === 'PROPERTY' ? 'property' : 'auction'
    assertPairSubjects(
      subjects,
      input,
      await currentReviewSubjectSnapshots(tx, reviewCase, mergedDraft),
      {
        currentKinds:
          rejectPair && !returnedRound ? ['property', 'auction'] : [targetKind],
        requireData: false,
        allowReturned: returnedRound,
        approvedSubjectIds: retainedSubjectEvidence(
          subjects,
          await findRetainedApprovals(tx, reviewCase.id)
        ).map((item) => item.subject.id)
      }
    )
    if (returnedRound) {
      // No live steps remain; the actor must belong to a configured group.
      const roundGroupIds = (
        await findReviewCaseApprovalStepsForCycle(
          tx,
          reviewCase.id,
          input.cycle
        )
      ).map((item) => item.groupId)
      const memberGroupIds = (
        await findActiveGroupsForUser(tx, input.actor.userId)
      ).map((item) => item.groupId)
      if (
        !input.actor.isSuperAdmin &&
        !memberGroupIds.some((groupId) => roundGroupIds.includes(groupId))
      )
        throw new ForbiddenError(
          'No eligible approval step for this actor',
          'REVIEW_CASE_APPROVAL_STEP_FORBIDDEN'
        )
      await persistSubjectDecision(tx, {
        ...input,
        reviewCase,
        subjects,
        step: null,
        actorUserId: input.actor.userId,
        actorIsSuperAdmin: input.actor.isSuperAdmin
      })
      return
    }
    const { steps, step } = await resolvePairActorStep(tx, subjects, input)
    await persistSubjectDecision(tx, {
      ...input,
      reviewCase,
      subjects,
      step: steps.find((item) => item.id === step.id)!,
      actorUserId: input.actor.userId,
      actorIsSuperAdmin: input.actor.isSuperAdmin
    })
  })
  await syncReviewCaseSearchIndex(fastify, input.reviewCaseId, 'upsert')
  return getReviewCaseApprovalWorkspace(
    fastify,
    input.reviewCaseId,
    input.actor
  )
}
