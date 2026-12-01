import { Prisma, type Prisma as PrismaTypes } from '@prisma/client'
import {
  ConflictError,
  UnprocessableEntityError
} from '../../../../http/errors'
import { recordAuditEvent } from '../../../audit/audit.service'
import type { AuditAction } from '../../../../interfaces/audit.interface'
import type { ReviewCaseDecisionBody } from '../../../../schemas/reviewCase'
import {
  updateReviewCaseApprovalStepByIdAndStatus,
  updateReviewCaseApprovalSteps,
  type ReviewCaseApprovalStepRecord
} from '../../../../dao/reviewCaseApprovalStep.dao'
import { updateOpenReviewCaseByIdAndVersion } from '../../../../dao/reviewCase.dao'
import { updateIngestionCandidates } from '../../../../dao/ingestionCandidate.dao'
import { findPropertyStatusById } from '../../../../dao/property.dao'
import {
  approveReviewCaseTransaction,
  rejectReviewCaseTransaction
} from './caseOutcome.service'
import {
  assertConflictFreeUnion,
  buildValidatedMergedRecord,
  selectQueuedPrimaryCandidate
} from '../reviewCaseRules'
import { assembleReviewCaseUnionState } from '../reviewCaseViewModel.service'
import { buildMergedEffectiveForCase } from '../reviewCaseQuery.service'
import type { LoadedReviewCase } from '../reviewCaseQuery.service'
import { queuedCandidates } from '../reviewCaseEditGuard'
import { assertRecordMaterializable } from '../../../catalogue/catalogueCompleteness'

type StepRecord = ReviewCaseApprovalStepRecord

export function resolveActorPendingStep(
  steps: StepRecord[],
  actorGroupIds: string[],
  groupId?: string,
  isSuperAdmin?: boolean
): StepRecord {
  const pending = isSuperAdmin
    ? steps.filter((step) => step.status === 'PENDING')
    : steps.filter(
        (step) =>
          step.status === 'PENDING' && actorGroupIds.includes(step.groupId)
      )

  if (groupId) {
    const match = pending.find((step) => step.groupId === groupId)
    if (!match) {
      throw new ConflictError(
        'No pending approval step for this actor',
        'REVIEW_CASE_STEP_NOT_PENDING'
      )
    }
    return match
  }

  if (pending.length === 0) {
    throw new ConflictError(
      'No pending approval step for this actor',
      'REVIEW_CASE_STEP_NOT_PENDING'
    )
  }

  if (pending.length > 1) {
    // A super admin acts for every remaining group. One step is enough to
    // enter that path; approve and reject then cover the rest.
    if (isSuperAdmin) {
      return [...pending].sort(
        (left, right) =>
          left.level - right.level || left.groupId.localeCompare(right.groupId)
      )[0]!
    }
    throw new UnprocessableEntityError(
      'Multiple pending approval items; pass groupId',
      'REVIEW_CASE_STEP_AMBIGUOUS'
    )
  }

  return pending[0]!
}

/** A legacy round has every group pending together. Requesting changes
 * cancels the whole cycle, so the earliest pending group is enough. */
export function changesRequestGroupId(
  steps: Array<Pick<StepRecord, 'status' | 'level' | 'groupId'>>,
  actorGroupIds: string[],
  groupId: string | undefined,
  isSuperAdmin?: boolean
): string | undefined {
  if (groupId) return groupId
  const pending = (
    isSuperAdmin
      ? steps.filter((step) => step.status === 'PENDING')
      : steps.filter(
          (step) =>
            step.status === 'PENDING' && actorGroupIds.includes(step.groupId)
        )
  ).sort((a, b) => a.level - b.level || a.groupId.localeCompare(b.groupId))
  if (pending.length <= 1) return undefined
  return pending[0]!.groupId
}

function stepsWithStatus(
  steps: StepRecord[],
  stepId: string,
  status: StepRecord['status']
): StepRecord[] {
  return steps.map((step) => (step.id === stepId ? { ...step, status } : step))
}

function allApprovedAtLevel(steps: StepRecord[], level: number): boolean {
  return steps
    .filter((step) => step.level === level)
    .every((step) => step.status === 'APPROVED')
}

function nextBlockedLevel(
  steps: StepRecord[],
  currentLevel: number
): number | null {
  const blocked = steps
    .filter((step) => step.level > currentLevel && step.status === 'BLOCKED')
    .map((step) => step.level)
  return blocked.length > 0 ? Math.min(...blocked) : null
}

function allStepsApproved(steps: StepRecord[]): boolean {
  return steps.every((step) => step.status === 'APPROVED')
}

async function claimPendingStep(
  tx: Prisma.TransactionClient,
  input: {
    step: StepRecord
    status: 'APPROVED' | 'REJECTED'
    actorUserId: string
    reasonCode?: string
    reasonNote?: string
  }
): Promise<void> {
  const claimed = await updateReviewCaseApprovalStepByIdAndStatus(
    tx,
    input.step.id,
    'PENDING',
    {
      status: input.status,
      decidedById: input.actorUserId,
      decidedAt: new Date(),
      reasonCode: input.reasonCode ?? null,
      reasonNote: input.reasonNote ?? null,
      version: { increment: 1 }
    }
  )
  if (claimed.count !== 1) {
    throw new ConflictError(
      'No pending approval step for this actor',
      'REVIEW_CASE_STEP_NOT_PENDING'
    )
  }
}

async function auditStepDecision(
  tx: Prisma.TransactionClient,
  input: {
    action: AuditAction
    step: StepRecord
    actorUserId: string
    requestId: string
    reasonCode?: string
    reasonNote?: string
  }
): Promise<void> {
  await recordAuditEvent(tx, {
    actorType: 'HUMAN',
    actorUserId: input.actorUserId,
    action: input.action,
    targetType: 'review_case_approval_step',
    targetId: input.step.id,
    requestId: input.requestId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote ?? null,
    afterData: {
      reviewCaseId: input.step.reviewCaseId,
      groupId: input.step.groupId,
      groupCode: input.step.group.code,
      level: input.step.level,
      cycle: input.step.cycle,
      stepId: input.step.id
    }
  })
}

export async function approveReviewCaseStepTransaction(
  tx: Prisma.TransactionClient,
  input: {
    reviewCase: LoadedReviewCase
    steps: StepRecord[]
    step: StepRecord
    actorUserId: string
    requestId: string
    decision: Extract<ReviewCaseDecisionBody, { decision: 'APPROVE' }>
    isSuperAdmin?: boolean
  }
): Promise<string | undefined> {
  let updatedSteps = [...input.steps]

  if (input.isSuperAdmin) {
    const stepsToApprove = input.steps.filter(
      (s) => s.status === 'PENDING' || s.status === 'BLOCKED'
    )

    if (stepsToApprove.length > 0) {
      await updateReviewCaseApprovalSteps(
        tx,
        {
          reviewCaseId: input.reviewCase.id,
          cycle: input.step.cycle,
          status: { in: ['PENDING', 'BLOCKED'] }
        },
        {
          status: 'APPROVED',
          decidedById: input.actorUserId,
          decidedAt: new Date(),
          reasonCode: input.decision.reasonCode ?? null,
          reasonNote: input.decision.reasonNote ?? null,
          version: { increment: 1 }
        }
      )

      for (const s of stepsToApprove) {
        await auditStepDecision(tx, {
          action: 'REVIEW_CASE_STEP_APPROVED',
          step: s,
          actorUserId: input.actorUserId,
          requestId: input.requestId,
          reasonCode: input.decision.reasonCode,
          reasonNote: input.decision.reasonNote
        })
        updatedSteps = stepsWithStatus(updatedSteps, s.id, 'APPROVED')
      }
    }
  } else {
    await claimPendingStep(tx, {
      step: input.step,
      status: 'APPROVED',
      actorUserId: input.actorUserId,
      reasonCode: input.decision.reasonCode,
      reasonNote: input.decision.reasonNote
    })
    await auditStepDecision(tx, {
      action: 'REVIEW_CASE_STEP_APPROVED',
      step: input.step,
      actorUserId: input.actorUserId,
      requestId: input.requestId,
      reasonCode: input.decision.reasonCode,
      reasonNote: input.decision.reasonNote
    })

    updatedSteps = stepsWithStatus(updatedSteps, input.step.id, 'APPROVED')
    if (allApprovedAtLevel(updatedSteps, input.step.level)) {
      const nextLevel = nextBlockedLevel(updatedSteps, input.step.level)
      if (nextLevel != null) {
        await updateReviewCaseApprovalSteps(
          tx,
          {
            reviewCaseId: input.reviewCase.id,
            cycle: input.step.cycle,
            level: nextLevel,
            status: 'BLOCKED'
          },
          { status: 'PENDING' }
        )
      }
    }
  }

  if (!allStepsApproved(updatedSteps)) {
    return undefined
  }

  return completeApprovedReviewCase(tx, {
    reviewCase: input.reviewCase,
    decision: input.decision,
    actorUserId: input.actorUserId,
    requestId: input.requestId,
    deferIfLive: true
  })
}

export type ApprovalDecision = Pick<
  Extract<ReviewCaseDecisionBody, { decision: 'APPROVE' }>,
  'propertyId' | 'documents' | 'reasonNote'
> & { reasonCode?: string }

/**
 * Writes a fully approved case to the catalogue. An update to a live property is
 * validated but not written when deferIfLive is set: it waits for a publisher.
 */
export async function completeApprovedReviewCase(
  tx: Prisma.TransactionClient,
  input: {
    reviewCase: LoadedReviewCase
    decision: ApprovalDecision
    actorUserId: string
    requestId: string
    deferIfLive: boolean
  }
): Promise<string | undefined> {
  const primaryCandidate = selectQueuedPrimaryCandidate(
    input.reviewCase.candidates
  )
  const { union, catalogueContext } = await assembleReviewCaseUnionState(
    tx,
    input.reviewCase
  )
  assertConflictFreeUnion(union.conflicts)
  const mergedEffective = buildMergedEffectiveForCase(
    input.reviewCase,
    catalogueContext?.catalogueEffective ?? null
  )
  const record = buildValidatedMergedRecord(
    primaryCandidate.rawData,
    mergedEffective
  )
  assertRecordMaterializable(record)

  const targetPropertyId =
    input.decision.propertyId ?? input.reviewCase.canonicalPropertyId
  if (input.deferIfLive && targetPropertyId) {
    const target = await findPropertyStatusById(tx, targetPropertyId)
    if (target?.status === 'ACTIVE') {
      if (input.decision.documents?.length) {
        throw new UnprocessableEntityError(
          'Document choices cannot be held for an update to a live property',
          'REVIEW_CASE_DOCUMENTS_NOT_DEFERRABLE'
        )
      }
      await deferApprovalUntilPublished(tx, {
        reviewCase: input.reviewCase,
        propertyId: targetPropertyId,
        actorUserId: input.actorUserId,
        requestId: input.requestId
      })
      return undefined
    }
  }

  const links = await approveReviewCaseTransaction(tx, {
    reviewCase: input.reviewCase,
    primaryCandidate,
    record,
    requestedPropertyId: input.decision.propertyId,
    documents: input.decision.documents,
    actorUserId: input.actorUserId,
    requestId: input.requestId,
    reasonCode: input.decision.reasonCode,
    reasonNote: input.decision.reasonNote
  })
  return links.propertyId
}

async function deferApprovalUntilPublished(
  tx: Prisma.TransactionClient,
  input: {
    reviewCase: LoadedReviewCase
    propertyId: string
    actorUserId: string
    requestId: string
  }
): Promise<void> {
  const claimed = await updateOpenReviewCaseByIdAndVersion(
    tx,
    input.reviewCase.id,
    input.reviewCase.version,
    {
      version: { increment: 1 },
      canonicalPropertyId: input.propertyId,
      awaitingPublishAt: new Date()
    }
  )
  if (claimed.count === 0) {
    throw new ConflictError('Review case version conflict', 'VERSION_CONFLICT')
  }
  await recordAuditEvent(tx, {
    actorType: 'HUMAN',
    actorUserId: input.actorUserId,
    action: 'REVIEW_CASE_AWAITING_PUBLISH',
    targetType: 'review_case',
    targetId: input.reviewCase.id,
    requestId: input.requestId,
    afterData: {
      propertyId: input.propertyId,
      approvalCycle: input.reviewCase.approvalCycle
    }
  })
}

export async function rejectReviewCaseStepTransaction(
  tx: Prisma.TransactionClient,
  input: {
    reviewCase: LoadedReviewCase
    step: StepRecord
    version: number
    actorUserId: string
    requestId: string
    reasonCode?: string
    reasonNote: string
  }
): Promise<void> {
  await claimPendingStep(tx, {
    step: input.step,
    status: 'REJECTED',
    actorUserId: input.actorUserId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote
  })
  await updateReviewCaseApprovalSteps(
    tx,
    {
      reviewCaseId: input.reviewCase.id,
      cycle: input.step.cycle,
      status: { in: ['PENDING', 'BLOCKED'] }
    },
    { status: 'CANCELLED' }
  )
  await auditStepDecision(tx, {
    action: 'REVIEW_CASE_STEP_REJECTED',
    step: input.step,
    actorUserId: input.actorUserId,
    requestId: input.requestId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote
  })
  await rejectReviewCaseTransaction(tx, {
    reviewCase: input.reviewCase,
    version: input.version,
    actorUserId: input.actorUserId,
    requestId: input.requestId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote
  })
}

export async function teardownCurrentApprovalCycle(
  tx: PrismaTypes.TransactionClient,
  input: {
    reviewCaseId: string
    version: number
    approvalCycle: number
    queued: Array<{ id: string; version: number }>
    recrawlReset: boolean
    clearFieldSelections: boolean
  }
): Promise<void> {
  await updateReviewCaseApprovalSteps(
    tx,
    {
      reviewCaseId: input.reviewCaseId,
      cycle: input.approvalCycle,
      status: { in: ['PENDING', 'BLOCKED', 'APPROVED'] }
    },
    { status: 'CANCELLED' }
  )

  const claimed = await updateOpenReviewCaseByIdAndVersion(
    tx,
    input.reviewCaseId,
    input.version,
    {
      version: { increment: 1 },
      submittedForApprovalAt: null,
      awaitingPublishAt: null,
      ...(input.recrawlReset ? { recrawlReset: true } : {}),
      ...(input.clearFieldSelections ? { fieldSelections: Prisma.DbNull } : {})
    }
  )
  if (claimed.count === 0) {
    throw new ConflictError('Review case version conflict', 'VERSION_CONFLICT')
  }

  if (input.queued.length === 0) {
    return
  }

  const candidatesUpdated = await updateIngestionCandidates(
    tx,
    {
      reviewCaseId: input.reviewCaseId,
      queueDisposition: 'QUEUE',
      OR: input.queued.map((candidate) => ({
        id: candidate.id,
        version: candidate.version
      }))
    },
    {
      status: 'DRAFT',
      version: { increment: 1 }
    }
  )
  if (candidatesUpdated.count !== input.queued.length) {
    throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
  }
}

export async function requestReviewCaseChangesTransaction(
  tx: Prisma.TransactionClient,
  input: {
    reviewCase: LoadedReviewCase
    step: StepRecord
    version: number
    actorUserId: string
    requestId: string
    reasonCode?: string
    reasonNote: string
  }
): Promise<void> {
  const queued = queuedCandidates(input.reviewCase.candidates)
  const stamped = await updateReviewCaseApprovalStepByIdAndStatus(
    tx,
    input.step.id,
    'PENDING',
    {
      status: 'CANCELLED',
      decidedById: input.actorUserId,
      decidedAt: new Date(),
      reasonCode: input.reasonCode ?? null,
      reasonNote: input.reasonNote,
      version: { increment: 1 }
    }
  )
  if (stamped.count !== 1) {
    throw new ConflictError(
      'No pending approval step for this actor',
      'REVIEW_CASE_STEP_NOT_PENDING'
    )
  }
  await teardownCurrentApprovalCycle(tx, {
    reviewCaseId: input.reviewCase.id,
    version: input.version,
    approvalCycle: input.step.cycle,
    queued,
    recrawlReset: false,
    clearFieldSelections: false
  })

  await recordAuditEvent(tx, {
    actorType: 'HUMAN',
    actorUserId: input.actorUserId,
    action: 'REVIEW_CASE_CHANGES_REQUESTED',
    targetType: 'review_case',
    targetId: input.reviewCase.id,
    requestId: input.requestId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote,
    afterData: {
      cycle: input.step.cycle,
      stepId: input.step.id,
      groupId: input.step.groupId,
      groupCode: input.step.group.code,
      level: input.step.level
    }
  })
}
