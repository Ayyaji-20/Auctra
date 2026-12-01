import { findRetainedApprovals } from '../../../../dao/approvalSignoff.dao'
import { retainedSubjectEvidence } from './retainedSubjectEvidence'
import type { Prisma } from '@prisma/client'
import {
  lockReviewCaseForApproval,
  updateReviewCaseById
} from '../../../../dao/reviewCase.dao'
import { findActiveGroupsForUser } from '../../../../dao/userGroupMember.dao'
import { findReviewCaseSubjectsForCycle } from '../../../../dao/reviewCaseSubject.dao'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'
import { ConflictError } from '../../../../http/errors'
import { isSuperAdminGroupCode } from '../../../access/constants'
import { loadReviewCaseWithClient } from '../reviewCaseQuery.service'
import { assembleReviewCaseUnionState } from '../reviewCaseViewModel.service'
import { approvalCycleIsInProgress } from '../reviewCaseEditGuard'
import { assertWorkspaceSubject } from './workspaceCorrections'
import { currentReviewSubjectSnapshots } from './reviewSubjectSnapshots'
import {
  assertSaveContext,
  refreshSubjectSnapshot,
  type SaveInput
} from './reviewCaseWorkspaceSave.service'

type MediaActor = {
  candidateId: string
  actorUserId: string
  requestId: string
  canReview?: boolean
  canApprove?: boolean
}

export async function prepareWorkspaceMediaEdit(
  tx: Prisma.TransactionClient,
  reviewCaseId: string | null,
  actor: MediaActor
) {
  if (!reviewCaseId) return null
  await lockReviewCaseForApproval(tx, reviewCaseId)
  const reviewCase = await loadReviewCaseWithClient(tx, reviewCaseId)
  if (!approvalCycleIsInProgress(reviewCase)) return null
  const groups = await findActiveGroupsForUser(tx, actor.actorUserId)
  const subjects = await findReviewCaseSubjectsForCycle(
    tx,
    reviewCaseId,
    reviewCase.approvalCycle
  )
  const property = subjects.find((subject) => subject.kind === 'PROPERTY')
  const candidate = reviewCase.candidates.find(
    (item) => item.id === actor.candidateId
  )
  if (!candidate)
    throw new ConflictError('Review candidate changed', 'VERSION_CONFLICT')
  const input: SaveInput = {
    reviewCaseId,
    version: reviewCase.version,
    cycle: reviewCase.approvalCycle,
    candidateId: actor.candidateId,
    candidateVersion: candidate.version,
    subjectKind: 'PROPERTY',
    subjectId: property?.id ?? null,
    subjectRevision: property?.revision ?? null,
    corrections: { property: {} },
    reasonCode: 'DATA_FIX',
    requestId: actor.requestId,
    actor: {
      userId: actor.actorUserId,
      canReview: Boolean(actor.canReview),
      canApprove: Boolean(actor.canApprove),
      isSuperAdmin: groups.some((item) =>
        isSuperAdminGroupCode(item.group.code)
      )
    }
  }
  await assertSaveContext(tx, reviewCase, input)
  const retained = retainedSubjectEvidence(
    subjects,
    await findRetainedApprovals(tx, reviewCase.id)
  )
  return { input, subjects, retained }
}

export async function finishWorkspaceMediaEdit(
  tx: Prisma.TransactionClient,
  context: Awaited<ReturnType<typeof prepareWorkspaceMediaEdit>>
) {
  if (!context) return
  const { input, subjects, retained } = context
  const current = await loadReviewCaseWithClient(tx, input.reviewCaseId)
  const { mergedDraft } = await assembleReviewCaseUnionState(tx, current)
  const snapshots = await currentReviewSubjectSnapshots(
    tx,
    current,
    mergedDraft
  )
  for (const subject of subjects) {
    const snapshot =
      subject.kind === 'PROPERTY' ? snapshots.property : snapshots.auction
    if (canonicalRequestHash(snapshot) === subject.contentHash) continue
    assertWorkspaceSubject(
      subject,
      {
        subjectId: subject.id,
        subjectRevision: subject.revision
      },
      { allowApproved: retained.some((item) => item.subject.id === subject.id) }
    )
    await refreshSubjectSnapshot(
      tx,
      { ...input, subjectKind: subject.kind },
      subject,
      current,
      mergedDraft
    )
  }
  await updateReviewCaseById(tx, input.reviewCaseId, {
    version: { increment: 1 }
  })
}
