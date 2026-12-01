import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import { ConflictError, NotFoundError } from '../../../http/errors'
import { findAwaitingPublishReviewCase } from '../../../dao/reviewCase.dao'
import { findPropertyById } from '../../../dao/property.dao'
import { lockPropertyForPublication } from '../../../dao/propertyPairPublication.dao'
import { findQueuedCandidateVersionsForReviewCase } from '../../../dao/ingestionCandidate.dao'
import { recordAuditEvent } from '../../audit/audit.service'
import {
  completeApprovedReviewCase,
  teardownCurrentApprovalCycle
} from '../reviewCases/approval/approvalSteps.service'
import { loadReviewCaseWithClient } from '../reviewCases/reviewCaseQuery.service'
import { syncReviewCaseSearchIndex } from '../reviewCases/search/reviewCaseSearchSync'
import { assertPairPublicationApproval } from './pairPublicationEvidence'
import { assembleReviewCaseUnionState } from '../reviewCases/reviewCaseViewModel.service'
import { currentReviewSubjectSnapshots } from '../reviewCases/approval/reviewSubjectSnapshots'
import { canonicalRequestHash } from '../../../shared/canonicalHash'

type ActorInput = {
  propertyId: string
  actorUserId: string
  requestId: string
}

/** Writes a waiting approved update to its property and closes the case as approved. */
export async function applyAwaitingUpdateTransaction(
  tx: Prisma.TransactionClient,
  reviewCaseId: string,
  input: ActorInput
): Promise<void> {
  const reviewCase = await loadReviewCaseWithClient(tx, reviewCaseId)
  if (!reviewCase.awaitingPublishAt) {
    throw new NotFoundError(
      'No approved update is waiting for this property',
      'PROPERTY_UPDATE_NOT_WAITING'
    )
  }
  const cycleSteps = reviewCase.approvalSteps.filter(
    (step) => step.cycle === reviewCase.approvalCycle
  )
  if (
    cycleSteps.length === 0 ||
    cycleSteps.some((step) => step.status !== 'APPROVED')
  ) {
    throw new ConflictError(
      'Approval was reset before publish',
      'REVIEW_CASE_APPROVAL_RESET'
    )
  }
  const subjects = await assertPairPublicationApproval(
    tx,
    reviewCase.id,
    reviewCase.approvalCycle
  )
  if (subjects) {
    const { mergedDraft } = await assembleReviewCaseUnionState(tx, reviewCase)
    const snapshots = await currentReviewSubjectSnapshots(
      tx,
      reviewCase,
      mergedDraft
    )
    if (
      (['property', 'auction'] as const).some(
        (kind) =>
          canonicalRequestHash(snapshots[kind]) !== subjects[kind].contentHash
      )
    )
      throw new ConflictError(
        'Approved update content changed',
        'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
      )
  }
  await completeApprovedReviewCase(tx, {
    reviewCase,
    decision: {},
    actorUserId: input.actorUserId,
    requestId: input.requestId,
    deferIfLive: false
  })
  await recordAuditEvent(tx, {
    actorType: 'HUMAN',
    actorUserId: input.actorUserId,
    action: 'PROPERTY_UPDATE_PUBLISHED',
    targetType: 'property',
    targetId: input.propertyId,
    requestId: input.requestId,
    afterData: { reviewCaseId }
  })
}

/** Publisher returns a waiting update to the steward with a note; the property is untouched. */
export async function sendBackAwaitingUpdate(
  fastify: FastifyInstance,
  input: ActorInput & { version: number; note: string }
): Promise<void> {
  const waiting = await fastify.prisma.$transaction(async (tx) => {
    await lockPropertyForPublication(tx, input.propertyId)
    const property = await findPropertyById(tx, input.propertyId)
    if (!property) {
      throw new NotFoundError('Property not found', 'PROPERTY_NOT_FOUND')
    }
    const waiting = await findAwaitingPublishReviewCase(tx, input.propertyId)
    if (!waiting) {
      throw new NotFoundError(
        'No approved update is waiting for this property',
        'PROPERTY_UPDATE_NOT_WAITING'
      )
    }
    if (property.version !== input.version) {
      throw new ConflictError('Property version conflict', 'VERSION_CONFLICT')
    }
    await teardownCurrentApprovalCycle(tx, {
      reviewCaseId: waiting.id,
      version: waiting.version,
      approvalCycle: waiting.approvalCycle,
      queued: await findQueuedCandidateVersionsForReviewCase(tx, waiting.id),
      recrawlReset: false,
      clearFieldSelections: false
    })
    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: 'REVIEW_CASE_SENT_BACK',
      targetType: 'review_case',
      targetId: waiting.id,
      requestId: input.requestId,
      reasonNote: input.note,
      afterData: {
        cycle: waiting.approvalCycle,
        groupCode: 'Publisher',
        propertyId: input.propertyId
      }
    })
    return waiting
  })
  await syncReviewCaseSearchIndex(fastify, waiting.id, 'upsert')
}
