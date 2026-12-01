import { Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import { ConflictError, UnprocessableEntityError } from '../../../http/errors'
import type { ReviewCaseMergeBody } from '../../../schemas/reviewCase'
import { recordAuditEvent } from '../../audit/audit.service'
import { getReviewCaseDetail } from './reviewCaseDetail.service'
import type { ReviewCaseDetailOut } from '../../../interfaces/reviewCase.interface'
import { loadReviewCaseOrThrow } from './reviewCaseQuery.service'
import {
  updateManyReviewCases,
  updateOpenReviewCaseByIdAndVersion
} from '../../../dao/reviewCase.dao'
import { updateIngestionCandidates } from '../../../dao/ingestionCandidate.dao'
import { assertReviewCaseEditsAllowed } from './reviewCaseEditGuard'
import { syncReviewCaseSearchIndex } from './search/reviewCaseSearchSync'

export type MergeReviewCaseInput = ReviewCaseMergeBody & {
  targetReviewCaseId: string
  actorUserId: string
  requestId: string
}

export async function mergeReviewCases(
  fastify: FastifyInstance,
  input: MergeReviewCaseInput
): Promise<ReviewCaseDetailOut> {
  const [target, source] = await Promise.all([
    loadReviewCaseOrThrow(fastify, input.targetReviewCaseId),
    loadReviewCaseOrThrow(fastify, input.sourceReviewCaseId)
  ])

  if (target.status !== 'OPEN' || source.status !== 'OPEN') {
    throw new ConflictError(
      'Only open review cases can be merged',
      'REVIEW_CASE_STATE_CONFLICT'
    )
  }

  if (target.version !== input.version) {
    throw new ConflictError('Review case version conflict', 'VERSION_CONFLICT')
  }

  assertReviewCaseEditsAllowed(target, { canReview: true })
  assertReviewCaseEditsAllowed(source, { canReview: true })

  if (target.reviewSubjectKey === source.reviewSubjectKey) {
    throw new UnprocessableEntityError(
      'Review cases already share the same subject key',
      'REVIEW_CASE_MERGE_INVALID'
    )
  }

  if (
    source.caseType !== 'CREATE' &&
    source.canonicalPropertyId !== target.canonicalPropertyId
  ) {
    throw new UnprocessableEntityError(
      'The source case is linked to a different canonical property',
      'REVIEW_CASE_MERGE_INVALID'
    )
  }

  await fastify.prisma.$transaction(async (tx) => {
    const updated = await updateOpenReviewCaseByIdAndVersion(
      tx,
      target.id,
      input.version,
      {
        caseType: 'CROSS_SOURCE_ENRICHMENT',
        catalogueActionIntent:
          target.catalogueActionIntent === 'CREATE' &&
          source.catalogueActionIntent === 'CREATE'
            ? 'CREATE'
            : 'UPDATE',
        canonicalPropertyId: target.canonicalPropertyId,
        hasPossibleDuplicate:
          target.hasPossibleDuplicate || source.hasPossibleDuplicate,
        fieldSelections: Prisma.DbNull,
        version: { increment: 1 }
      }
    )

    if (updated.count === 0) {
      throw new ConflictError(
        'Review case version conflict',
        'VERSION_CONFLICT'
      )
    }

    const superseded = await updateManyReviewCases(
      tx,
      {
        id: source.id,
        status: 'OPEN',
        version: source.version
      },
      {
        status: 'SUPERSEDED',
        closedAt: new Date(),
        version: { increment: 1 }
      }
    )
    if (superseded.count === 0) {
      throw new ConflictError(
        'Source review case changed during merge',
        'VERSION_CONFLICT'
      )
    }

    await updateIngestionCandidates(
      tx,
      { reviewCaseId: source.id },
      { reviewCaseId: target.id }
    )

    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: 'REVIEW_CASE_MERGED',
      targetType: 'review_case',
      targetId: target.id,
      requestId: input.requestId,
      afterData: {
        sourceReviewCaseId: source.id,
        movedCandidateCount: source.candidates.length
      }
    })
  })

  await syncReviewCaseSearchIndex(fastify, target.id, 'upsert')
  await syncReviewCaseSearchIndex(fastify, source.id, 'delete')

  return getReviewCaseDetail(fastify, target.id)
}
