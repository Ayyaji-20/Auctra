import type { Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import { ConflictError } from '../../../http/errors'
import type { ReviewCaseDraftBody } from '../../../schemas/reviewCase'
import { recordAuditEvent } from '../../audit/audit.service'
import { getReviewCaseDetail } from './reviewCaseDetail.service'
import type { ReviewCaseDetailOut } from '../../../interfaces/reviewCase.interface'
import { loadReviewCaseOrThrow } from './reviewCaseQuery.service'
import { updateOpenReviewCaseByIdAndVersion } from '../../../dao/reviewCase.dao'
import { assertReviewCaseEditsAllowed } from './reviewCaseEditGuard'
import { syncReviewCaseSearchIndex } from './search/reviewCaseSearchSync'
import { findReviewCaseSubjectsForCycle } from '../../../dao/reviewCaseSubject.dao'

export type UpdateReviewCaseDraftInput = ReviewCaseDraftBody & {
  reviewCaseId: string
  actorUserId: string
  requestId: string
  canReview?: boolean
  canApprove?: boolean
}

export async function updateReviewCaseDraft(
  fastify: FastifyInstance,
  input: UpdateReviewCaseDraftInput
): Promise<ReviewCaseDetailOut> {
  const reviewCase = await loadReviewCaseOrThrow(fastify, input.reviewCaseId)

  if (reviewCase.status !== 'OPEN') {
    throw new ConflictError(
      'Review case cannot be updated in its current state',
      'REVIEW_CASE_STATE_CONFLICT'
    )
  }

  if (reviewCase.version !== input.version) {
    throw new ConflictError('Review case version conflict', 'VERSION_CONFLICT')
  }

  assertReviewCaseEditsAllowed(reviewCase, {
    canReview: Boolean(input.canReview),
    canApprove: Boolean(input.canApprove)
  })
  if (
    (
      await findReviewCaseSubjectsForCycle(
        fastify.prisma,
        reviewCase.id,
        reviewCase.approvalCycle
      )
    ).length
  ) {
    throw new ConflictError(
      'Use the paired workspace to save subject corrections',
      'REVIEW_CASE_PAIRED_WORKSPACE_REQUIRED'
    )
  }

  await fastify.prisma.$transaction(async (tx) => {
    const updated = await updateOpenReviewCaseByIdAndVersion(
      tx,
      reviewCase.id,
      input.version,
      {
        fieldSelections: input.fieldSelections as Prisma.InputJsonValue,
        version: { increment: 1 }
      }
    )

    if (updated.count === 0) {
      throw new ConflictError(
        'Review case version conflict',
        'VERSION_CONFLICT'
      )
    }

    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: 'REVIEW_CASE_DRAFT_UPDATED',
      targetType: 'review_case',
      targetId: reviewCase.id,
      requestId: input.requestId,
      afterData: {
        version: reviewCase.version + 1,
        fieldSelections: input.fieldSelections as Prisma.InputJsonValue
      }
    })
  })

  await syncReviewCaseSearchIndex(fastify, reviewCase.id, 'upsert')

  return getReviewCaseDetail(fastify, reviewCase.id)
}
