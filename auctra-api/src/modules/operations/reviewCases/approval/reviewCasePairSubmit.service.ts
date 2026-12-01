import type { FastifyInstance } from 'fastify'
import type { ReviewCasePairSubmitBody } from '../../../../schemas/reviewCasePairSubmit'
import {
  ConflictError,
  ForbiddenError,
  UnprocessableEntityError
} from '../../../../http/errors'
import { findApproverGroups } from '../../../../dao/approverGroup.dao'
import { findReviewCaseSubjectsForCycle } from '../../../../dao/reviewCaseSubject.dao'
import {
  lockReviewCaseForApproval,
  updateOpenReviewCaseByIdAndVersion
} from '../../../../dao/reviewCase.dao'
import { updateIngestionCandidates } from '../../../../dao/ingestionCandidate.dao'
import { recordAuditEvent } from '../../../audit/audit.service'
import { assertRecordMaterializable } from '../../../catalogue/catalogueCompleteness'
import { loadReviewCaseWithClient } from '../reviewCaseQuery.service'
import { assembleReviewCaseUnionState } from '../reviewCaseViewModel.service'
import {
  assertConflictFreeUnion,
  assertOpenReviewCase,
  buildValidatedMergedRecord,
  selectQueuedPrimaryCandidate
} from '../reviewCaseRules'
import { syncReviewCaseSearchIndex } from '../search/reviewCaseSearchSync'
import { assertPairSubmissionContext } from './submissionSubjects'
import { currentReviewSubjectSnapshots } from './reviewSubjectSnapshots'
import { initializeSubmittedSubjects } from './submissionSubjectWrites'
import { assertSingleQueuedAuction } from './pairApprovalRules'
import { getReviewCaseApprovalWorkspace } from './reviewCaseApprovalWorkspace.service'

export async function submitReviewCasePair(
  fastify: FastifyInstance,
  input: ReviewCasePairSubmitBody & {
    reviewCaseId: string
    requestId: string
    actor: {
      userId: string
      canReview: boolean
      canApprove: boolean
      isSuperAdmin: boolean
    }
  }
) {
  if (!input.actor.canReview)
    throw new ForbiddenError('Insufficient permissions', 'FORBIDDEN')
  await fastify.prisma.$transaction(async (tx) => {
    await lockReviewCaseForApproval(tx, input.reviewCaseId)
    const reviewCase = await loadReviewCaseWithClient(tx, input.reviewCaseId)
    assertOpenReviewCase(reviewCase, input.version)
    const previous = await findReviewCaseSubjectsForCycle(
      tx,
      reviewCase.id,
      reviewCase.approvalCycle
    )
    assertPairSubmissionContext(reviewCase, previous, input)
    assertSingleQueuedAuction(reviewCase)
    const { union, mergedDraft } = await assembleReviewCaseUnionState(
      tx,
      reviewCase
    )
    assertConflictFreeUnion(union.conflicts)
    if (!mergedDraft.property || !mergedDraft.auction)
      throw new UnprocessableEntityError(
        'This workflow requires a property and an auction',
        'REVIEW_CASE_PAIR_REQUIRED'
      )
    const record = buildValidatedMergedRecord(
      selectQueuedPrimaryCandidate(reviewCase.candidates).rawData,
      mergedDraft
    )
    assertRecordMaterializable(record)
    const groups = await findApproverGroups(tx)
    if (!groups.length)
      throw new UnprocessableEntityError(
        'Approver groups are not configured',
        'APPROVER_GROUPS_EMPTY'
      )
    if (groups.some((item) => item.group.status !== 'ACTIVE'))
      throw new UnprocessableEntityError(
        'Approver groups must be active',
        'APPROVER_GROUPS_INACTIVE'
      )
    const snapshots = await currentReviewSubjectSnapshots(
      tx,
      reviewCase,
      mergedDraft
    )
    const subjects = await initializeSubmittedSubjects(tx, {
      reviewCase,
      previous,
      snapshots,
      groups,
      actorUserId: input.actor.userId,
      requestId: input.requestId
    })
    const cycle = reviewCase.approvalCycle + 1
    const claimed = await updateOpenReviewCaseByIdAndVersion(
      tx,
      reviewCase.id,
      input.version,
      {
        approvalCycle: cycle,
        pairedCycle: cycle,
        submittedForApprovalAt: new Date(),
        awaitingPublishAt: null,
        recrawlReset: false,
        version: { increment: 1 }
      }
    )
    if (claimed.count !== 1)
      throw new ConflictError(
        'Review case version conflict',
        'VERSION_CONFLICT'
      )
    const changed = await updateIngestionCandidates(
      tx,
      {
        reviewCaseId: reviewCase.id,
        queueDisposition: 'QUEUE',
        OR: input.candidateVersions.map((item) => ({
          id: item.candidateId,
          version: item.version
        }))
      },
      { status: 'PENDING_APPROVAL', version: { increment: 1 } }
    )
    if (changed.count !== input.candidateVersions.length)
      throw new ConflictError('Review candidates changed', 'VERSION_CONFLICT')
    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actor.userId,
      requestId: input.requestId,
      action: 'REVIEW_CASE_SUBMITTED_FOR_APPROVAL',
      targetType: 'review_case',
      targetId: reviewCase.id,
      reasonNote: input.reasonNote,
      afterData: {
        cycle,
        version: input.version + 1,
        workflow: 'PAIRED',
        subjects: subjects.map((item) => ({
          id: item.id,
          kind: item.kind,
          subjectKey: item.subjectKey,
          revision: item.revision,
          contentHash: item.contentHash,
          status: item.status
        }))
      }
    })
  })
  await syncReviewCaseSearchIndex(fastify, input.reviewCaseId, 'upsert')
  return getReviewCaseApprovalWorkspace(
    fastify,
    input.reviewCaseId,
    input.actor
  )
}
