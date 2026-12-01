import { ConflictError } from '../../../../http/errors'
import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'
import type { Prisma } from '@prisma/client'
import type { ApproverGroupRecord } from '../../../../dao/approverGroup.dao'
import { createReviewCaseSubject } from '../../../../dao/reviewCaseSubject.dao'
import {
  createReviewCaseApprovalSteps,
  findReviewCaseApprovalStepsForCycle
} from '../../../../dao/reviewCaseApprovalStep.dao'
import { recordAuditEvent } from '../../../audit/audit.service'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'
import type { LoadedReviewCase } from '../reviewCaseQuery.service'
import type { currentReviewSubjectSnapshots } from './reviewSubjectSnapshots'
import { submissionSubjectKey } from './submissionSubjects'
import { acceptedSubjectProof } from './acceptedSubjectProof'
import {
  createApprovalSignoffs,
  createRetainedApproval
} from '../../../../dao/approvalSignoff.dao'
import {
  pairSubjectReferences,
  signoffSubjectColumns
} from './pairApprovalEvidence'

export async function initializeSubmittedSubjects(
  tx: Prisma.TransactionClient,
  input: {
    reviewCase: LoadedReviewCase
    previous: ReviewCaseSubject[]
    snapshots: Awaited<ReturnType<typeof currentReviewSubjectSnapshots>>
    groups: ApproverGroupRecord[]
    actorUserId: string
    requestId: string
  }
) {
  const subjects: ReviewCaseSubject[] = []
  const cycle = input.reviewCase.approvalCycle + 1
  for (const kind of ['PROPERTY', 'AUCTION'] as const) {
    const snapshotData =
      input.snapshots[kind === 'PROPERTY' ? 'property' : 'auction']
    const contentHash = canonicalRequestHash(snapshotData)
    const previous = input.previous.find((item) => item.kind === kind)
    const subjectKey = submissionSubjectKey(
      input.reviewCase,
      kind,
      snapshotData,
      previous
    )
    const proof = await acceptedSubjectProof(tx, {
      canonicalPropertyId: input.reviewCase.canonicalPropertyId,
      kind,
      subjectKey,
      contentHash,
      previous,
      groups: input.groups
    })
    const sameIdentity = previous?.subjectKey === subjectKey
    const revision = sameIdentity
      ? previous.revision + (previous.contentHash === contentHash ? 0 : 1)
      : 1
    const subject = await createReviewCaseSubject(tx, {
      reviewCaseId: input.reviewCase.id,
      cycle,
      kind,
      subjectKey,
      status: proof ? 'APPROVED' : 'PENDING',
      revision,
      snapshotData,
      contentHash
    })
    if (!subject)
      throw new ConflictError('Review evidence changed', 'VERSION_CONFLICT')
    subjects.push(subject)
    if (proof) {
      await createRetainedApproval(tx, {
        reviewCaseId: input.reviewCase.id,
        cycle,
        subjectKind: kind,
        subjectId: subject.id,
        subjectRevision: revision,
        contentHash,
        sourceReviewCaseId: proof.source.reviewCaseId,
        sourceCycle: proof.source.cycle,
        sourceSubjectId: proof.source.id,
        sourceSubjectRevision: proof.source.revision,
        reviewers: proof.reviewers
      })
      await recordAuditEvent(tx, {
        actorType: 'HUMAN',
        actorUserId: input.actorUserId,
        requestId: input.requestId,
        action: 'REVIEW_CASE_SUBJECT_APPROVAL_RETAINED',
        targetType: 'review_case',
        targetId: input.reviewCase.id,
        afterData: {
          cycle,
          kind,
          subject: { id: subject.id, revision, contentHash },
          sourceCaseId: proof.source.reviewCaseId,
          sourceCycle: proof.source.cycle,
          sourceSubject: {
            id: proof.source.id,
            revision: proof.source.revision,
            contentHash: proof.source.contentHash
          },
          reviewers: proof.reviewers
        }
      })
    }
  }
  const fullyRetained = subjects.every((item) => item.status === 'APPROVED')
  const minLevel = Math.min(...input.groups.map((item) => item.level))
  await createReviewCaseApprovalSteps(
    tx,
    input.groups.map((group) => ({
      reviewCaseId: input.reviewCase.id,
      cycle,
      groupId: group.groupId,
      level: group.level,
      status: fullyRetained
        ? 'APPROVED'
        : group.level === minLevel
          ? 'PENDING'
          : 'BLOCKED'
    }))
  )
  if (fullyRetained) {
    const steps = await findReviewCaseApprovalStepsForCycle(
      tx,
      input.reviewCase.id,
      cycle
    )
    await createApprovalSignoffs(
      tx,
      steps.map((step) => ({
        reviewCaseId: input.reviewCase.id,
        stepId: step.id,
        cycle,
        stepVersion: step.version,
        kind: 'CARRIED_FORWARD',
        approvesProperty: false,
        approvesAuction: false,
        actorUserId: input.actorUserId,
        ...signoffSubjectColumns(subjects)
      }))
    )
    for (const step of steps)
      await recordAuditEvent(tx, {
        actorType: 'HUMAN',
        actorUserId: input.actorUserId,
        requestId: input.requestId,
        action: 'REVIEW_CASE_PAIR_STEP_CARRIED_FORWARD',
        targetType: 'review_case_approval_step',
        targetId: step.id,
        afterData: {
          reviewCaseId: input.reviewCase.id,
          cycle,
          stepVersion: step.version,
          subjects: pairSubjectReferences(subjects)
        }
      })
  }
  return subjects
}
