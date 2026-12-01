import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'
import type { Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import type { ReviewCaseWorkspaceSaveBody } from '../../../../schemas/reviewCaseWorkspaceSave'
import { asEffectiveRecord } from '../../../../schemas/effectiveRecord'
import type { EffectiveRecord } from '../../../../schemas/effectiveRecord'
import { ConflictError, ForbiddenError } from '../../../../http/errors'
import { deepMerge, isPlainObject } from '../../../../shared/objects'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'
import { findActiveGroupsForUser } from '../../../../dao/userGroupMember.dao'
import {
  findReviewCaseSubjectsForCycle,
  updateEditableReviewCaseSubject
} from '../../../../dao/reviewCaseSubject.dao'
import { correctOperationsCandidateTransaction } from '../../candidates/candidateCorrection.service'
import { computeCorrectionFieldDiff } from '../../candidates/candidateEffectiveData'
import { recordAuditEvent } from '../../../audit/audit.service'
import {
  assertOpenReviewCase,
  buildValidatedMergedRecord,
  selectQueuedPrimaryCandidate
} from '../reviewCaseRules'
import {
  loadReviewCaseWithClient,
  type LoadedReviewCase
} from '../reviewCaseQuery.service'
import {
  assembleReviewCaseUnionState,
  parseReviewCaseFieldSelections
} from '../reviewCaseViewModel.service'
import {
  assertReviewCaseEditsAllowed,
  approvalCycleIsInProgress,
  returnedSubjectKinds
} from '../reviewCaseEditGuard'
import { syncReviewCaseSearchIndex } from '../search/reviewCaseSearchSync'
import { getReviewCaseApprovalWorkspace } from './reviewCaseApprovalWorkspace.service'
import { currentReviewSubjectSnapshots } from './reviewSubjectSnapshots'
import { eligibleApprovalGroupIds } from './approvalActor'
import { currentPairStepIds, stepsForCurrentPair } from './pairApprovalEvidence'
import {
  findApprovalSignoffs,
  findRetainedApprovals
} from '../../../../dao/approvalSignoff.dao'
import { retainedSubjectEvidence } from './retainedSubjectEvidence'
import { lockReviewCaseForApproval } from '../../../../dao/reviewCase.dao'
import {
  assertWorkspaceSubject,
  selectionsForWorkspaceCorrections
} from './workspaceCorrections'

type WorkspaceSaveActor = {
  userId: string
  canReview: boolean
  canApprove: boolean
  isSuperAdmin: boolean
}
export type SaveInput = ReviewCaseWorkspaceSaveBody & {
  reviewCaseId: string
  requestId: string
  actor: WorkspaceSaveActor
}

export async function assertSaveContext(
  tx: Prisma.TransactionClient,
  reviewCase: LoadedReviewCase,
  input: SaveInput
) {
  assertOpenReviewCase(reviewCase, input.version)
  if (reviewCase.approvalCycle !== input.cycle)
    throw new ConflictError('Approval cycle changed', 'VERSION_CONFLICT')
  const inProgress = approvalCycleIsInProgress(reviewCase)
  const subjects = await findReviewCaseSubjectsForCycle(
    tx,
    reviewCase.id,
    input.cycle
  )
  const returned = returnedSubjectKinds(reviewCase, subjects)
  const returnedSibling =
    returned.length > 0 && !returned.includes(input.subjectKind)
  if (returnedSibling) {
    const groups = await findActiveGroupsForUser(tx, input.actor.userId)
    const cycleGroups = reviewCase.approvalSteps
      .filter((step) => step.cycle === input.cycle)
      .map((step) => step.groupId)
    if (
      !input.actor.canApprove ||
      (!input.actor.isSuperAdmin &&
        !groups.some((group) => cycleGroups.includes(group.groupId)))
    ) {
      throw new ConflictError(
        'This subject was not sent back for changes',
        'REVIEW_CASE_SUBJECT_NOT_RETURNED'
      )
    }
  }
  // A verified approver may correct the sibling while the returned subject stays with the steward.
  const canCorrectDraft = input.actor.canReview || returnedSibling
  assertReviewCaseEditsAllowed(reviewCase, {
    ...input.actor,
    canReview: canCorrectDraft
  })
  const primary = selectQueuedPrimaryCandidate(reviewCase.candidates)
  if (
    primary.id !== input.candidateId ||
    primary.version !== input.candidateVersion
  ) {
    throw new ConflictError(
      'Primary review candidate changed',
      'VERSION_CONFLICT'
    )
  }
  if (inProgress) {
    const groups = await findActiveGroupsForUser(tx, input.actor.userId)
    const steps = reviewCase.approvalSteps.filter(
      (step) => step.cycle === input.cycle
    )
    const evidence = await findApprovalSignoffs(
      tx,
      steps.map((step) => step.id)
    )
    const eligible = eligibleApprovalGroupIds(
      stepsForCurrentPair(steps, currentPairStepIds(steps, subjects, evidence)),
      {
        groupIds: groups.map((group) => group.groupId),
        isSuperAdmin: input.actor.isSuperAdmin
      }
    )
    if (!eligible.length)
      throw new ForbiddenError(
        'No eligible approval step for editing',
        'REVIEW_CASE_APPROVAL_STEP_FORBIDDEN'
      )
  }
  return { primary, canCorrectDraft, subjects, inProgress }
}

export async function refreshSubjectSnapshot(
  tx: Prisma.TransactionClient,
  input: SaveInput,
  subject: ReviewCaseSubject,
  current: LoadedReviewCase,
  mergedDraft: EffectiveRecord
) {
  const snapshots = await currentReviewSubjectSnapshots(
    tx,
    current,
    mergedDraft
  )
  const snapshotData =
    subject.kind === 'PROPERTY' ? snapshots.property : snapshots.auction
  const contentHash = canonicalRequestHash(snapshotData)
  if (contentHash === subject.contentHash) return
  const updated = await updateEditableReviewCaseSubject(tx, subject, {
    snapshotData,
    contentHash
  })
  if (updated.count !== 1)
    throw new ConflictError(
      'Review subject version conflict',
      'VERSION_CONFLICT'
    )
  await recordAuditEvent(tx, {
    actorType: 'HUMAN',
    actorUserId: input.actor.userId,
    requestId: input.requestId,
    action: 'REVIEW_CASE_DRAFT_UPDATED',
    targetType: 'review_case',
    targetId: input.reviewCaseId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote,
    beforeData: {
      subjectId: subject.id,
      kind: subject.kind,
      revision: subject.revision,
      contentHash: subject.contentHash,
      status: subject.status,
      snapshotData: subject.snapshotData
    },
    afterData: {
      subjectId: subject.id,
      kind: subject.kind,
      revision: subject.revision + 1,
      contentHash,
      status: subject.status === 'APPROVED' ? 'PENDING' : subject.status,
      snapshotData
    }
  })
}

function assertAuctionIdentity(
  subject: ReviewCaseSubject | undefined,
  before: unknown,
  after: unknown
) {
  if (!subject) return
  const recorded =
    isPlainObject(subject.snapshotData) &&
    isPlainObject(subject.snapshotData.data)
      ? subject.snapshotData.data.sourceAuctionId
      : undefined
  const beforeId = isPlainObject(before) ? before.sourceAuctionId : undefined
  const afterId = isPlainObject(after) ? after.sourceAuctionId : undefined
  if (
    (recorded ?? null) !== (beforeId ?? null) ||
    (beforeId ?? null) !== (afterId ?? null)
  ) {
    throw new ConflictError(
      'Cannot replace the selected auction during editing',
      'REVIEW_CASE_AUCTION_CHANGED'
    )
  }
}

export async function saveReviewCaseWorkspace(
  fastify: FastifyInstance,
  input: SaveInput
) {
  const changed = await fastify.prisma.$transaction(async (tx) => {
    await lockReviewCaseForApproval(tx, input.reviewCaseId)
    const reviewCase = await loadReviewCaseWithClient(tx, input.reviewCaseId)
    const { canCorrectDraft, subjects, inProgress } = await assertSaveContext(
      tx,
      reviewCase,
      input
    )
    const subject = subjects.find((item) => item.kind === input.subjectKind)
    const retained = retainedSubjectEvidence(
      subjects,
      await findRetainedApprovals(tx, reviewCase.id)
    )
    assertWorkspaceSubject(subject, input, {
      allowReturned: input.actor.canReview && !inProgress,
      allowApproved: retained.some((item) => item.subject.id === subject?.id)
    })
    const { mergedDraft } = await assembleReviewCaseUnionState(tx, reviewCase)
    const after = asEffectiveRecord(
      deepMerge(mergedDraft as Record<string, unknown>, input.corrections)
    )
    if (input.subjectKind === 'AUCTION')
      assertAuctionIdentity(subject, mergedDraft.auction, after.auction)
    const changes = computeCorrectionFieldDiff(mergedDraft, after)
    if (!changes.length) return false
    const fieldSelections = selectionsForWorkspaceCorrections(
      parseReviewCaseFieldSelections(reviewCase),
      mergedDraft,
      changes
    )
    await correctOperationsCandidateTransaction(
      tx,
      {
        candidateId: input.candidateId,
        version: input.candidateVersion,
        actorUserId: input.actor.userId,
        requestId: input.requestId,
        canReview: canCorrectDraft,
        canApprove: input.actor.canApprove,
        corrections: input.corrections,
        reasonCode: input.reasonCode,
        reasonNote: input.reasonNote
      },
      { reviewCaseVersion: input.version, fieldSelections, requireValid: true }
    )
    const current = await loadReviewCaseWithClient(tx, input.reviewCaseId)
    const saved = await assembleReviewCaseUnionState(tx, current)
    buildValidatedMergedRecord(
      selectQueuedPrimaryCandidate(current.candidates).rawData,
      saved.mergedDraft
    )
    if (subject)
      await refreshSubjectSnapshot(
        tx,
        input,
        subject,
        current,
        saved.mergedDraft
      )
    return true
  })
  if (changed)
    await syncReviewCaseSearchIndex(fastify, input.reviewCaseId, 'upsert')
  return getReviewCaseApprovalWorkspace(
    fastify,
    input.reviewCaseId,
    input.actor
  )
}
