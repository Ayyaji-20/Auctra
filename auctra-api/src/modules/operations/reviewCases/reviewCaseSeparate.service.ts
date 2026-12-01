import { Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import { ConflictError } from '../../../http/errors'
import {
  createOpenReviewCase,
  updateOpenReviewCaseByIdAndVersion
} from '../../../dao/reviewCase.dao'
import { updateIngestionCandidateById } from '../../../dao/ingestionCandidate.dao'
import { recordAuditEvent } from '../../audit/audit.service'
import { getReviewCaseDetail } from './reviewCaseDetail.service'
import type { ReviewCaseDetailOut } from '../../../interfaces/reviewCase.interface'
import { loadReviewCaseOrThrow } from './reviewCaseQuery.service'
import { assertReviewCaseEditsAllowed } from './reviewCaseEditGuard'
import { selectPrimaryCandidate } from './reviewCaseRules'
import { syncReviewCaseSearchIndex } from './search/reviewCaseSearchSync'

export type SeparateReviewCaseInput = {
  reviewCaseId: string
  actorUserId: string
  requestId: string
}

/**
 * Separates candidates or unlinks catalogue property when reviewer decides
 * listings are actually unique properties ("Keep Both as Separate").
 */
export async function separateReviewCase(
  fastify: FastifyInstance,
  input: SeparateReviewCaseInput
): Promise<ReviewCaseDetailOut> {
  const reviewCase = await loadReviewCaseOrThrow(fastify, input.reviewCaseId)

  if (reviewCase.status !== 'OPEN') {
    throw new ConflictError(
      'Only open review cases can be separated',
      'REVIEW_CASE_STATE_CONFLICT'
    )
  }

  assertReviewCaseEditsAllowed(reviewCase, { canReview: true })

  const primary = selectPrimaryCandidate(reviewCase.candidates)
  const others = reviewCase.candidates.filter(
    (candidate) => candidate.id !== primary.id
  )
  const unlinkCatalogue = Boolean(reviewCase.canonicalPropertyId)
  const createdCaseIds: string[] = []

  await fastify.prisma.$transaction(async (tx) => {
    const claimed = await updateOpenReviewCaseByIdAndVersion(
      tx,
      reviewCase.id,
      reviewCase.version,
      {
        hasPossibleDuplicate: false,
        ...(unlinkCatalogue
          ? {
              canonicalPropertyId: null,
              caseType: 'CREATE',
              catalogueActionIntent: 'CREATE'
            }
          : {}),
        ...(unlinkCatalogue || others.length > 0
          ? { fieldSelections: Prisma.DbNull }
          : {}),
        version: { increment: 1 }
      }
    )
    if (claimed.count !== 1) {
      throw new ConflictError(
        'Review case version conflict',
        'VERSION_CONFLICT'
      )
    }

    // The primary stays on this case; every other candidate gets its own open case.
    for (const candidate of others) {
      const newCase = await createOpenReviewCase(tx, {
        reviewSubjectKey:
          candidate.recordKey ?? `source:${candidate.sourceRecordId}`,
        caseType: 'CREATE',
        catalogueActionIntent: 'CREATE',
        canonicalPropertyId: null
      })
      createdCaseIds.push(newCase.id)
      await updateIngestionCandidateById(tx, candidate.id, {
        reviewCaseId: newCase.id
      })
    }

    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: 'REVIEW_CASE_SEPARATED',
      targetType: 'review_case',
      targetId: reviewCase.id,
      requestId: input.requestId,
      afterData: {
        createdCaseIds,
        unlinkedCatalogue: unlinkCatalogue
      }
    })
  })

  await syncReviewCaseSearchIndex(fastify, reviewCase.id, 'upsert')
  for (const id of createdCaseIds) {
    await syncReviewCaseSearchIndex(fastify, id, 'upsert')
  }

  return getReviewCaseDetail(fastify, reviewCase.id)
}
