import type { Prisma } from '@prisma/client'
import type { ReviewCaseAttachmentInput } from '../../../../interfaces/reviewCaseAttachment.interface'
import type { IngestionRecord } from '../../../ingestion/contracts/v1/record'
import {
  lockOpenReviewCaseBySubject,
  updateOpenReviewCaseByIdAndVersion
} from '../../../../dao/reviewCase.dao'
import {
  findLatestQueuedCandidateForSourceIdentity,
  findQueuedCandidateVersionsForReviewCase,
  updateIngestionCandidateById
} from '../../../../dao/ingestionCandidate.dao'
import { ConflictError } from '../../../../http/errors'
import { recordAuditEvent } from '../../../audit/audit.service'
import { listingIdentityFromRecord } from '../../../catalogue/catalogueMaterialization'
import { teardownCurrentApprovalCycle } from '../approval/approvalSteps.service'
import { approvalCycleIsInProgress } from '../reviewCaseEditGuard'

/** Helpers shared by case intake and same-portal revisions. */

export type ReviewCaseClient = Prisma.TransactionClient

export type OpenReviewCase = NonNullable<
  Awaited<ReturnType<typeof lockOpenReviewCaseBySubject>>
>

type ObservationHashes = {
  identityHash: string | null
  contentHash: string | null
}

/** Same listing identity and same content: the scraper saw nothing new. */
export function isExactObservationDuplicate(
  queued: ObservationHashes,
  incoming: ObservationHashes
): boolean {
  if (!queued.identityHash || !queued.contentHash) return false
  if (!incoming.identityHash || !incoming.contentHash) return false
  return (
    queued.identityHash === incoming.identityHash &&
    queued.contentHash === incoming.contentHash
  )
}

/** The newest still-queued candidate in this case for the record's source listing. */
export async function findLatestQueuedObservation(
  tx: ReviewCaseClient,
  reviewCaseId: string,
  sourceId: string,
  record: IngestionRecord
) {
  const identity = listingIdentityFromRecord(record)
  return findLatestQueuedCandidateForSourceIdentity(tx, {
    reviewCaseId,
    sourceId,
    sourceRecordId: identity.sourceRecordId,
    fallbackIdentityHash: identity.fallbackIdentityHash
  })
}

/** Hide the incoming candidate as a duplicate inside the case, with audit trail. */
export async function acknowledgeDuplicateObservation(
  tx: ReviewCaseClient,
  input: ReviewCaseAttachmentInput,
  reviewCaseId: string,
  reviewSubjectKey: string
): Promise<{ reviewCaseId: string; queueDisposition: 'HIDDEN_DUPLICATE' }> {
  await updateIngestionCandidateById(tx, input.candidateId, {
    reviewCaseId,
    queueDisposition: 'HIDDEN_DUPLICATE',
    status: 'DUPLICATE'
  })
  await recordAuditEvent(tx, {
    actorType: 'SCRAPER',
    actorScraperId: input.scraperId,
    action: 'CANDIDATE_AUTO_ACKNOWLEDGED',
    targetType: 'ingestion_candidate',
    targetId: input.candidateId,
    requestId: input.requestId,
    afterData: {
      resolution: input.resolution,
      decision: 'DUPLICATE_OBSERVATION',
      reviewCaseId,
      reviewSubjectKey,
      recordKey: input.record.recordKey,
      sourceRecordId: input.record.sourceRecordId ?? null
    }
  })
  await recordAuditEvent(tx, {
    actorType: 'SCRAPER',
    actorScraperId: input.scraperId,
    action: 'REVIEW_CASE_OBSERVATION_ATTACHED',
    targetType: 'review_case',
    targetId: reviewCaseId,
    requestId: input.requestId,
    afterData: {
      candidateId: input.candidateId,
      disposition: 'HIDDEN_DUPLICATE',
      reviewSubjectKey
    }
  })
  return { reviewCaseId, queueDisposition: 'HIDDEN_DUPLICATE' }
}

/**
 * New data is arriving in an open case. If approval has started, the cycle is
 * reset (approvers must look again) and the reset is audited; otherwise only the
 * case version is bumped.
 */
export async function prepareExistingCaseForNewObservation(
  tx: ReviewCaseClient,
  openCase: OpenReviewCase,
  trigger: ReviewCaseAttachmentInput
): Promise<void> {
  if (approvalCycleIsInProgress(openCase)) {
    const cycleSteps = openCase.approvalSteps
      .filter((step) => step.cycle === openCase.approvalCycle)
      .sort((left, right) => left.level - right.level)
      .map((step) => ({
        group: step.group.name,
        level: step.level,
        status: step.status,
        decidedAt: step.decidedAt?.toISOString() ?? null
      }))
    await teardownCurrentApprovalCycle(tx, {
      reviewCaseId: openCase.id,
      version: openCase.version,
      approvalCycle: openCase.approvalCycle,
      queued: await findQueuedCandidateVersionsForReviewCase(tx, openCase.id),
      recrawlReset: true,
      clearFieldSelections: true
    })
    await recordAuditEvent(tx, {
      actorType: 'SCRAPER',
      actorScraperId: trigger.scraperId,
      action: 'REVIEW_CASE_APPROVAL_RESET',
      targetType: 'review_case',
      targetId: openCase.id,
      requestId: trigger.requestId,
      beforeData: {
        approvalCycle: openCase.approvalCycle,
        submittedForApprovalAt:
          openCase.submittedForApprovalAt?.toISOString() ?? null,
        steps: cycleSteps
      },
      afterData: {
        reason: 'NEW_PORTAL_DATA',
        candidateId: trigger.candidateId,
        recordKey: trigger.record.recordKey,
        sourceRecordId: trigger.record.sourceRecordId ?? null
      }
    })
    return
  }

  const claimed = await updateOpenReviewCaseByIdAndVersion(
    tx,
    openCase.id,
    openCase.version,
    { version: { increment: 1 } }
  )
  if (claimed.count === 0) {
    throw new ConflictError('Review case version conflict', 'VERSION_CONFLICT')
  }
}
