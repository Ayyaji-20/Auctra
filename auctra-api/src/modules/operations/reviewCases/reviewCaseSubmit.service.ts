import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import { ConflictError, UnprocessableEntityError } from '../../../http/errors'
import { assertRecordMaterializable } from '../../catalogue/catalogueCompleteness'
import { recordAuditEvent } from '../../audit/audit.service'
import {
  findApproverGroups,
  type ApproverGroupRecord
} from '../../../dao/approverGroup.dao'
import { createReviewCaseApprovalSteps } from '../../../dao/reviewCaseApprovalStep.dao'
import { updateOpenReviewCaseByIdAndVersion } from '../../../dao/reviewCase.dao'
import { updateIngestionCandidates } from '../../../dao/ingestionCandidate.dao'
import type { ReviewCaseSubmitBody } from '../../../schemas/reviewCase'
import type { ReviewCaseDetailOut } from '../../../interfaces/reviewCase.interface'
import { getReviewCaseDetail } from './reviewCaseDetail.service'
import {
  buildMergedEffectiveForCase,
  loadReviewCaseOrThrow,
  loadReviewCaseWithClient
} from './reviewCaseQuery.service'
import { assembleReviewCaseUnionState } from './reviewCaseViewModel.service'
import {
  assertConflictFreeUnion,
  assertOpenReviewCase,
  buildValidatedMergedRecord,
  selectQueuedPrimaryCandidate
} from './reviewCaseRules'
import { queuedCandidates } from './reviewCaseEditGuard'
import { syncReviewCaseSearchIndex } from './search/reviewCaseSearchSync'
import { findReviewCaseSubjectsForCycle } from '../../../dao/reviewCaseSubject.dao'

export type SubmitReviewCaseInput = ReviewCaseSubmitBody & {
  reviewCaseId: string
  actorUserId: string
  requestId: string
}

function assertPrimaryDraft(status: string): asserts status is 'DRAFT' {
  if (status === 'PENDING_APPROVAL') {
    throw new ConflictError(
      'Review case cannot be edited while approval is in progress',
      'REVIEW_CASE_APPROVAL_IN_PROGRESS'
    )
  }
  if (status !== 'DRAFT') {
    throw new ConflictError(
      'Review case is not ready to send for approval',
      'REVIEW_CASE_SUBMIT_CONFLICT'
    )
  }
}

export async function submitReviewCase(
  fastify: FastifyInstance,
  input: SubmitReviewCaseInput
): Promise<ReviewCaseDetailOut> {
  const reviewCase = await loadReviewCaseOrThrow(fastify, input.reviewCaseId)
  assertOpenReviewCase(reviewCase, input.version)
  const primary = selectQueuedPrimaryCandidate(reviewCase.candidates)
  assertPrimaryDraft(primary.status)

  const approverGroups = await findApproverGroups(fastify.prisma)
  if (approverGroups.length === 0) {
    throw new UnprocessableEntityError(
      'Approver groups are not configured',
      'APPROVER_GROUPS_EMPTY'
    )
  }

  await fastify.prisma.$transaction(async (tx) => {
    const transactionCase = await loadReviewCaseWithClient(tx, reviewCase.id)
    assertOpenReviewCase(transactionCase, input.version)
    if (
      (
        await findReviewCaseSubjectsForCycle(
          tx,
          transactionCase.id,
          transactionCase.approvalCycle
        )
      ).length
    ) {
      throw new ConflictError(
        'Paired subjects require scoped submission integration',
        'REVIEW_CASE_PAIRED_SUBMISSION_REQUIRED'
      )
    }
    const transactionPrimary = selectQueuedPrimaryCandidate(
      transactionCase.candidates
    )
    assertPrimaryDraft(transactionPrimary.status)

    const { union, catalogueContext } = await assembleReviewCaseUnionState(
      tx,
      transactionCase
    )
    assertConflictFreeUnion(union.conflicts)
    const mergedEffective = buildMergedEffectiveForCase(
      transactionCase,
      catalogueContext?.catalogueEffective ?? null
    )
    const record = buildValidatedMergedRecord(
      transactionPrimary.rawData,
      mergedEffective
    )
    assertRecordMaterializable(record)

    const queued = queuedCandidates(transactionCase.candidates)
    const nextCycle = transactionCase.approvalCycle + 1
    const minLevel = Math.min(
      ...approverGroups.map((item: ApproverGroupRecord) => item.level)
    )

    const claimed = await updateOpenReviewCaseByIdAndVersion(
      tx,
      transactionCase.id,
      input.version,
      {
        approvalCycle: nextCycle,
        submittedForApprovalAt: new Date(),
        recrawlReset: false,
        version: { increment: 1 }
      }
    )
    if (claimed.count === 0) {
      throw new ConflictError(
        'Review case version conflict',
        'VERSION_CONFLICT'
      )
    }

    await createReviewCaseApprovalSteps(
      tx,
      approverGroups.map((item: ApproverGroupRecord) => ({
        reviewCaseId: transactionCase.id,
        cycle: nextCycle,
        level: item.level,
        groupId: item.groupId,
        status: item.level === minLevel ? 'PENDING' : 'BLOCKED'
      }))
    )

    const candidatesUpdated = await updateIngestionCandidates(
      tx,
      {
        reviewCaseId: transactionCase.id,
        queueDisposition: 'QUEUE',
        OR: queued.map((candidate) => ({
          id: candidate.id,
          version: candidate.version
        }))
      },
      {
        status: 'PENDING_APPROVAL',
        version: { increment: 1 }
      }
    )
    if (candidatesUpdated.count !== queued.length) {
      throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
    }

    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: 'REVIEW_CASE_SUBMITTED_FOR_APPROVAL',
      targetType: 'review_case',
      targetId: transactionCase.id,
      requestId: input.requestId,
      reasonNote: input.reasonNote ?? null,
      afterData: {
        cycle: nextCycle,
        version: transactionCase.version + 1,
        itemCount: approverGroups.length
      } as Prisma.InputJsonValue
    })
  })

  await syncReviewCaseSearchIndex(fastify, reviewCase.id, 'upsert')

  return getReviewCaseDetail(fastify, reviewCase.id)
}
