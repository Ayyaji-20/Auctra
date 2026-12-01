import { Prisma } from '@prisma/client'
import type { ReviewCaseAttachmentInput } from '../../../../interfaces/reviewCaseAttachment.interface'
import {
  lockOpenReviewCaseBySubject,
  updateOpenReviewCaseByIdAndVersion
} from '../../../../dao/reviewCase.dao'
import {
  findIngestionCandidateByIdOrThrow,
  findOpenReviewCaseSubjectKeyBySourceIdentity,
  findQueuedCandidateVersionsForReviewCase,
  findQueuedCandidatesForSourceIdentity,
  updateIngestionCandidateById,
  updateIngestionCandidates
} from '../../../../dao/ingestionCandidate.dao'
import { ConflictError } from '../../../../http/errors'
import { isPlainObject } from '../../../../shared/objects'
import { recordAuditEvent } from '../../../audit/audit.service'
import { listingIdentityFromRecord } from '../../../catalogue/catalogueMaterialization'
import { approvalCycleIsInProgress } from '../reviewCaseEditGuard'
import { sourceIdentitySubjectKey } from './reviewSubjectResolution.service'
import {
  acknowledgeDuplicateObservation,
  findLatestQueuedObservation,
  isExactObservationDuplicate,
  prepareExistingCaseForNewObservation,
  type OpenReviewCase,
  type ReviewCaseClient
} from './observationDedup'

/**
 * Same portal, same listing, arriving again while a case is open.
 * The open case is found by the portal's own subject key, or by any open case
 * already holding a candidate with this source identity.
 */
export async function lockPortalCase(
  tx: ReviewCaseClient,
  input: ReviewCaseAttachmentInput,
  sourceKey: string
): Promise<OpenReviewCase | null> {
  const bySubject = await lockOpenReviewCaseBySubject(tx, sourceKey)
  if (bySubject) {
    return bySubject
  }
  const identity = listingIdentityFromRecord(input.record)
  const subjectKey = await findOpenReviewCaseSubjectKeyBySourceIdentity(tx, {
    sourceId: input.sourceId,
    sourceRecordId: identity.sourceRecordId,
    fallbackIdentityHash: identity.fallbackIdentityHash
  })
  if (!subjectKey || subjectKey === sourceKey) {
    return null
  }
  return lockOpenReviewCaseBySubject(tx, subjectKey)
}

/** Field paths a steward changed, e.g. `property.title`, from a candidate's corrections. */
function correctedPaths(value: unknown, prefix = ''): string[] {
  if (!isPlainObject(value)) {
    return prefix ? [prefix] : []
  }
  return Object.entries(value).flatMap(([key, child]) =>
    correctedPaths(child, prefix ? `${prefix}.${key}` : key)
  )
}

/**
 * Newer data from the same portal replaces the queued ("live") candidate:
 * - nothing queued yet → queue the incoming one;
 * - identical content → hide incoming as duplicate (refresh observedAt if newer);
 * - older than live → hide incoming;
 * - approval running → reset the cycle and queue incoming next to live;
 * - otherwise → copy incoming data onto live (keeps field selections) and hide incoming.
 */
export async function reviseSamePortalCandidate(
  tx: ReviewCaseClient,
  input: ReviewCaseAttachmentInput,
  openCase: OpenReviewCase
): Promise<{
  reviewCaseId: string
  queueDisposition: 'HIDDEN_DUPLICATE' | 'QUEUE'
}> {
  const incoming = await findIngestionCandidateByIdOrThrow(
    tx,
    input.candidateId
  )
  const live = await findLatestQueuedObservation(
    tx,
    openCase.id,
    input.sourceId,
    input.record
  )
  if (!live) {
    await updateIngestionCandidateById(tx, incoming.id, {
      reviewCaseId: openCase.id,
      queueDisposition: 'QUEUE'
    })
    return { reviewCaseId: openCase.id, queueDisposition: 'QUEUE' }
  }

  if (
    isExactObservationDuplicate(live, {
      identityHash: input.identityHash,
      contentHash: input.contentHash
    })
  ) {
    if (incoming.observedAt > live.observedAt) {
      await updateIngestionCandidateById(tx, live.id, {
        observedAt: incoming.observedAt
      })
    }
    return acknowledgeDuplicateObservation(
      tx,
      input,
      openCase.id,
      openCase.reviewSubjectKey
    )
  }

  if (incoming.observedAt <= live.observedAt) {
    await updateIngestionCandidateById(tx, incoming.id, {
      reviewCaseId: openCase.id,
      queueDisposition: 'HIDDEN_DUPLICATE',
      status: 'DUPLICATE'
    })
    return { reviewCaseId: openCase.id, queueDisposition: 'HIDDEN_DUPLICATE' }
  }

  const approvalWasRunning = approvalCycleIsInProgress(openCase)
  await prepareExistingCaseForNewObservation(tx, openCase, input)

  if (approvalWasRunning) {
    await updateIngestionCandidateById(tx, incoming.id, {
      reviewCaseId: openCase.id,
      queueDisposition: 'QUEUE'
    })
    return { reviewCaseId: openCase.id, queueDisposition: 'QUEUE' }
  }

  const editedFields = correctedPaths(live.correctedData)
  if (editedFields.length > 0) {
    await recordAuditEvent(tx, {
      actorType: 'SCRAPER',
      actorScraperId: input.scraperId,
      action: 'REVIEW_CASE_DRAFT_INVALIDATED',
      targetType: 'review_case',
      targetId: openCase.id,
      requestId: input.requestId,
      beforeData: { candidateId: live.id, editedFields },
      afterData: {
        reason: 'NEW_PORTAL_DATA',
        candidateId: incoming.id,
        recordKey: input.record.recordKey
      }
    })
  }
  await updateIngestionCandidateById(tx, live.id, {
    rawData: incoming.rawData ?? Prisma.DbNull,
    normalizedData: incoming.normalizedData as Prisma.InputJsonValue,
    identityHash: incoming.identityHash,
    contentHash: incoming.contentHash,
    observedAt: incoming.observedAt,
    sourceRecordId: incoming.sourceRecordId,
    sourceUrl: incoming.sourceUrl,
    correctedData: Prisma.DbNull,
    status: 'DRAFT'
  })
  await updateIngestionCandidateById(tx, incoming.id, {
    reviewCaseId: openCase.id,
    queueDisposition: 'HIDDEN_DUPLICATE',
    status: 'DUPLICATE'
  })
  return { reviewCaseId: openCase.id, queueDisposition: 'HIDDEN_DUPLICATE' }
}

/** A different portal's listing matched an open case of the same property (cross-source). */
export async function attachPortalToExistingCase(
  tx: ReviewCaseClient,
  input: ReviewCaseAttachmentInput,
  openCase: OpenReviewCase
): Promise<{ reviewCaseId: string; queueDisposition: 'QUEUE' }> {
  await prepareExistingCaseForNewObservation(tx, openCase, input)
  await updateIngestionCandidateById(tx, input.candidateId, {
    reviewCaseId: openCase.id,
    queueDisposition: 'QUEUE'
  })
  await recordAuditEvent(tx, {
    actorType: 'SCRAPER',
    actorScraperId: input.scraperId,
    action: 'REVIEW_CASE_OBSERVATION_ATTACHED',
    targetType: 'review_case',
    targetId: openCase.id,
    requestId: input.requestId,
    afterData: {
      candidateId: input.candidateId,
      disposition: 'QUEUE',
      reviewSubjectKey: openCase.reviewSubjectKey,
      resolution: input.resolution
    }
  })
  return { reviewCaseId: openCase.id, queueDisposition: 'QUEUE' }
}

/**
 * If a newer scrape returns to the currently linked listing data, retire stale
 * queued observations for that same source identity. This prevents an obsolete
 * update from remaining approvable after the source has reverted to catalogue data.
 */
export async function reconcileUnchangedObservation(
  tx: ReviewCaseClient,
  input: ReviewCaseAttachmentInput
): Promise<string | null> {
  const sourceKey = sourceIdentitySubjectKey(input.sourceId, input.record)
  if (!sourceKey) {
    return null
  }

  const openCase = await lockPortalCase(tx, input, sourceKey)
  if (!openCase) {
    return null
  }

  const identity = listingIdentityFromRecord(input.record)
  const candidateQuery = {
    reviewCaseId: openCase.id,
    sourceId: input.sourceId,
    sourceRecordId: identity.sourceRecordId,
    fallbackIdentityHash: identity.fallbackIdentityHash
  }
  const queuedForIdentity = await findQueuedCandidatesForSourceIdentity(
    tx,
    candidateQuery
  )
  const latest = queuedForIdentity[0]
  if (!latest) {
    return null
  }

  const incomingObservedAt = new Date(input.record.observedAt)
  if (
    incomingObservedAt <= latest.observedAt ||
    !input.identityHash ||
    !input.contentHash ||
    !latest.identityHash ||
    !latest.contentHash ||
    isExactObservationDuplicate(
      { identityHash: input.identityHash, contentHash: input.contentHash },
      { identityHash: latest.identityHash, contentHash: latest.contentHash }
    )
  ) {
    return null
  }

  const allQueuedBefore = await findQueuedCandidateVersionsForReviewCase(
    tx,
    openCase.id
  )
  const staleIds = new Set(queuedForIdentity.map((candidate) => candidate.id))
  const remainingBefore = allQueuedBefore.filter(
    (candidate) => !staleIds.has(candidate.id)
  )

  // Changes to the queued union invalidate the active approval cycle. If approval
  // has not started, the helper only bumps the case version and preserves selections.
  await prepareExistingCaseForNewObservation(tx, openCase, input)

  // Approval teardown increments candidate versions, so re-read the stale candidates
  // before applying the optimistic update.
  const staleAfterReset = await findQueuedCandidatesForSourceIdentity(
    tx,
    candidateQuery
  )
  if (staleAfterReset.length > 0) {
    const hidden = await updateIngestionCandidates(
      tx,
      {
        reviewCaseId: openCase.id,
        queueDisposition: 'QUEUE',
        OR: staleAfterReset.map((candidate) => ({
          id: candidate.id,
          version: candidate.version
        }))
      },
      {
        status: 'DUPLICATE',
        queueDisposition: 'HIDDEN_DUPLICATE',
        version: { increment: 1 }
      }
    )
    if (hidden.count !== staleAfterReset.length) {
      throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
    }
  }

  let finalStatus: 'OPEN' | 'SUPERSEDED' = 'OPEN'
  if (remainingBefore.length === 0) {
    const superseded = await updateOpenReviewCaseByIdAndVersion(
      tx,
      openCase.id,
      openCase.version + 1,
      {
        status: 'SUPERSEDED',
        submittedForApprovalAt: null,
        closedAt: new Date(),
        version: { increment: 1 }
      }
    )
    if (superseded.count === 0) {
      throw new ConflictError(
        'Review case version conflict',
        'VERSION_CONFLICT'
      )
    }
    finalStatus = 'SUPERSEDED'
  }

  await recordAuditEvent(tx, {
    actorType: 'SCRAPER',
    actorScraperId: input.scraperId,
    action: 'REVIEW_CASE_OBSERVATION_RECONCILED',
    targetType: 'review_case',
    targetId: openCase.id,
    requestId: input.requestId,
    afterData: {
      decision: 'UNCHANGED_OBSERVATION_SUPERSEDED_QUEUED_CHANGE',
      reviewCaseStatus: finalStatus,
      staleCandidateIds: staleAfterReset.map((candidate) => candidate.id),
      recordKey: input.record.recordKey,
      sourceRecordId: input.record.sourceRecordId ?? null,
      observedAt: input.record.observedAt
    }
  })

  return openCase.id
}
