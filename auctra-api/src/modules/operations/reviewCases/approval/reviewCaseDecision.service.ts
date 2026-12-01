import type { FastifyInstance } from 'fastify'
import type { ReviewCaseDetailOut } from '../../../../interfaces/reviewCase.interface'
import { ConflictError, ForbiddenError } from '../../../../http/errors'
import type { ReviewCaseDecisionBody } from '../../../../schemas/reviewCase'
import {
  getLatestReviewCaseDecisionAudit,
  reviewCaseDecisionAuditMatchesRequest
} from '../../../audit/auditQuery.service'
import { findReviewCaseApprovalStepsForCycle } from '../../../../dao/reviewCaseApprovalStep.dao'
import { findActiveGroupsForUser } from '../../../../dao/userGroupMember.dao'
import { getReviewCaseDetail } from '../reviewCaseDetail.service'
import {
  loadReviewCaseOrThrow,
  loadReviewCaseWithClient
} from '../reviewCaseQuery.service'
import {
  assertOpenReviewCase,
  selectQueuedPrimaryCandidate
} from '../reviewCaseRules'
import {
  approveReviewCaseStepTransaction,
  changesRequestGroupId,
  rejectReviewCaseStepTransaction,
  requestReviewCaseChangesTransaction,
  resolveActorPendingStep
} from './approvalSteps.service'
import { rejectReviewCaseTransaction } from './caseOutcome.service'
import { syncCatalogueWorkflow } from '../../catalogue/catalogueWorkflowIndex'
import { syncReviewCaseSearchIndex } from '../search/reviewCaseSearchSync'
import {
  decideReviewSubjectsByRevision,
  findReviewCaseSubjectsForCycle
} from '../../../../dao/reviewCaseSubject.dao'
import { approvalCycleIsInProgress } from '../reviewCaseEditGuard'

export type DecideReviewCaseInput = ReviewCaseDecisionBody & {
  reviewCaseId: string
  actorUserId: string
  requestId: string
  isSuperAdmin?: boolean
  canReview?: boolean
  canApprove?: boolean
}

async function replayTerminalDecision(
  fastify: FastifyInstance,
  reviewCase: Awaited<ReturnType<typeof loadReviewCaseOrThrow>>,
  input: DecideReviewCaseInput
): Promise<ReviewCaseDetailOut | null> {
  if (reviewCase.status === 'OPEN' || input.decision === 'REQUEST_CHANGES') {
    return null
  }

  const audit = await getLatestReviewCaseDecisionAudit(
    fastify.prisma,
    reviewCase.id
  )
  if (audit && reviewCaseDecisionAuditMatchesRequest(audit, input)) {
    return getReviewCaseDetail(fastify, reviewCase.id)
  }

  throw new ConflictError(
    'Review case decision conflicts with a prior decision',
    'REVIEW_CASE_DECISION_CONFLICT'
  )
}

function assertPrimaryPendingApproval(status: string): void {
  if (status !== 'PENDING_APPROVAL') {
    throw new ConflictError(
      'No pending approval step for this actor',
      'REVIEW_CASE_STEP_NOT_PENDING'
    )
  }
}

export async function decideReviewCase(
  fastify: FastifyInstance,
  input: DecideReviewCaseInput
): Promise<ReviewCaseDetailOut> {
  const reviewCase = await loadReviewCaseOrThrow(fastify, input.reviewCaseId)
  const replay = await replayTerminalDecision(fastify, reviewCase, input)
  if (replay) {
    return replay
  }

  assertOpenReviewCase(reviewCase, input.version)
  const primary = selectQueuedPrimaryCandidate(reviewCase.candidates)
  const draftReject = input.decision === 'REJECT' && primary.status === 'DRAFT'
  if (draftReject) {
    if (!input.canReview && !input.canApprove) {
      throw new ForbiddenError('Insufficient permissions', 'FORBIDDEN')
    }
  } else if (!input.canApprove) {
    throw new ForbiddenError('Insufficient permissions', 'FORBIDDEN')
  }
  if (!draftReject) {
    assertPrimaryPendingApproval(primary.status)
  }

  const memberships = await findActiveGroupsForUser(
    fastify.prisma,
    input.actorUserId
  )
  const actorGroupIds = memberships.map((row) => row.groupId)

  let propertyId: string | undefined
  await fastify.prisma.$transaction(async (tx) => {
    const transactionCase = await loadReviewCaseWithClient(tx, reviewCase.id)
    assertOpenReviewCase(transactionCase, input.version)
    const subjects = await findReviewCaseSubjectsForCycle(
      tx,
      transactionCase.id,
      transactionCase.approvalCycle
    )
    const transactionPrimary = selectQueuedPrimaryCandidate(
      transactionCase.candidates
    )
    // A round sent back to the steward can be rejected as a whole review.
    // An approval still in progress stays on the property and auction pages.
    const stewardReject =
      input.decision === 'REJECT' &&
      transactionPrimary.status === 'DRAFT' &&
      !approvalCycleIsInProgress(transactionCase)
    if (subjects.length && !stewardReject) {
      throw new ConflictError(
        'This listing is in approval. Reject it from Properties or Auctions.',
        'REVIEW_CASE_PAIRED_WORKSPACE_REQUIRED'
      )
    }
    if (input.decision === 'REJECT' && transactionPrimary.status === 'DRAFT') {
      if (subjects.length) {
        const updated = await decideReviewSubjectsByRevision(
          tx,
          subjects,
          'REJECTED'
        )
        const expected = subjects.filter((subject) =>
          ['PENDING', 'APPROVED', 'CHANGES_REQUESTED'].includes(subject.status)
        ).length
        if (updated.count !== expected) {
          throw new ConflictError('Review subjects changed', 'VERSION_CONFLICT')
        }
      }
      await rejectReviewCaseTransaction(tx, {
        reviewCase: transactionCase,
        version: input.version,
        actorUserId: input.actorUserId,
        requestId: input.requestId,
        reasonCode: input.reasonCode,
        reasonNote: input.reasonNote
      })
      return
    }
    assertPrimaryPendingApproval(transactionPrimary.status)

    const steps = await findReviewCaseApprovalStepsForCycle(
      tx,
      transactionCase.id,
      transactionCase.approvalCycle
    )
    const legacyRound =
      !subjects.some((subject) => subject.kind === 'PROPERTY') &&
      !subjects.some((subject) => subject.kind === 'AUCTION')
    const groupId =
      input.decision === 'REQUEST_CHANGES' && legacyRound
        ? changesRequestGroupId(
            steps,
            actorGroupIds,
            input.groupId,
            input.isSuperAdmin
          )
        : input.groupId
    const step = resolveActorPendingStep(
      steps,
      actorGroupIds,
      groupId,
      input.isSuperAdmin
    )

    if (input.decision === 'REJECT') {
      await rejectReviewCaseStepTransaction(tx, {
        reviewCase: transactionCase,
        step,
        version: input.version,
        actorUserId: input.actorUserId,
        requestId: input.requestId,
        reasonCode: input.reasonCode,
        reasonNote: input.reasonNote
      })
      return
    }

    if (input.decision === 'REQUEST_CHANGES') {
      await requestReviewCaseChangesTransaction(tx, {
        reviewCase: transactionCase,
        step,
        version: input.version,
        actorUserId: input.actorUserId,
        requestId: input.requestId,
        reasonCode: input.reasonCode,
        reasonNote: input.reasonNote
      })
      return
    }

    propertyId = await approveReviewCaseStepTransaction(tx, {
      reviewCase: transactionCase,
      steps,
      step,
      actorUserId: input.actorUserId,
      requestId: input.requestId,
      decision: input,
      isSuperAdmin: input.isSuperAdmin
    })
  })

  if (propertyId) {
    await syncCatalogueWorkflow(fastify, { propertyId: propertyId })
  }

  const after = await getReviewCaseDetail(fastify, reviewCase.id)
  await syncReviewCaseSearchIndex(fastify, reviewCase.id, 'upsert')

  return after
}
