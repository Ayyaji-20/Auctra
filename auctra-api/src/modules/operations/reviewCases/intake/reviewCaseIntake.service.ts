import type { CatalogueActionIntent, ReviewCaseType } from '@prisma/client'
import type {
  ReviewCaseAttachmentInput,
  ReviewCaseAttachmentResult
} from '../../../../interfaces/reviewCaseAttachment.interface'
import type { ObservationResolution } from '../../../../interfaces/catalogue.interface'
import {
  createOpenReviewCase,
  lockOpenReviewCaseBySubject,
  updateOpenReviewCaseType,
  updateReviewCaseById
} from '../../../../dao/reviewCase.dao'
import { updateIngestionCandidateById } from '../../../../dao/ingestionCandidate.dao'
import { recordAuditEvent } from '../../../audit/audit.service'
import {
  hasPossibleDuplicateFromGrouping,
  matchablePropertyFingerprint,
  resolveCrossSourceGrouping
} from './crossSourceMatch.service'
import {
  resolvePrimarySubjectKey,
  sourceIdentitySubjectKey
} from './reviewSubjectResolution.service'
import {
  acknowledgeDuplicateObservation,
  findLatestQueuedObservation,
  isExactObservationDuplicate,
  prepareExistingCaseForNewObservation,
  type OpenReviewCase,
  type ReviewCaseClient
} from './observationDedup'
import {
  attachPortalToExistingCase,
  lockPortalCase,
  reconcileUnchangedObservation,
  reviseSamePortalCandidate
} from './portalRevision'

async function openCaseForCrossSourceGroup(
  tx: ReviewCaseClient,
  input: ReviewCaseAttachmentInput,
  sourceKey: string,
  grouping: Awaited<ReturnType<typeof resolveCrossSourceGrouping>>,
  catalogueActionIntent: CatalogueActionIntent
): Promise<ReviewCaseAttachmentResult> {
  const canonicalPropertyId =
    grouping.kind === 'one' ? grouping.house.propertyId : null
  const possibleDuplicate = hasPossibleDuplicateFromGrouping(grouping.kind)
  const resolved = await createOrReuseOpenCase(
    tx,
    {
      ...input,
      linkedPropertyId: canonicalPropertyId,
      crossSource: Boolean(canonicalPropertyId)
    },
    {
      reviewSubjectKey: sourceKey,
      caseType: canonicalPropertyId
        ? 'CROSS_SOURCE_ENRICHMENT'
        : caseTypeFromResolution(input.resolution, false),
      catalogueActionIntent: canonicalPropertyId
        ? 'UPDATE'
        : catalogueActionIntent,
      propertyFingerprint:
        grouping.kind === 'skip' ? null : grouping.fingerprint,
      hasPossibleDuplicate: possibleDuplicate
    }
  )
  if (
    possibleDuplicate &&
    grouping.kind === 'one' &&
    grouping.house.openCaseId
  ) {
    await updateReviewCaseById(tx, grouping.house.openCaseId, {
      hasPossibleDuplicate: true
    })
  }
  if (grouping.kind === 'none' && grouping.blocked) {
    await recordAuditEvent(tx, {
      actorType: 'SCRAPER',
      actorScraperId: input.scraperId,
      action: 'REVIEW_CASE_MATCH_BLOCKED',
      targetType: 'review_case',
      targetId: resolved.reviewCase.id,
      requestId: input.requestId,
      afterData: {
        candidateId: input.candidateId,
        otherReviewCaseId: grouping.blocked.openCaseId,
        otherPropertyId: grouping.blocked.propertyId,
        blockedBy: grouping.blocked.blockedBy
      }
    })
  }
  return queueCandidate(tx, input, resolved, sourceKey)
}

/**
 * Entry point from ingestion: every valid scraped record lands here (inside the
 * observation transaction) and is attached to an open review case.
 *
 * Inbox "open work" uses three fields on purpose:
 * candidate.status DRAFT, queueDisposition QUEUE, and reviewCase.status OPEN.
 * Do not collapse them without a product decision; they are not the same machine.
 *
 * Routing:
 * 1. EXISTING_UNCHANGED → reconcile (may retire stale queued changes), candidate RESOLVED.
 * 2. Not linked to a property yet, record has a source identity:
 *    a. an open case for this portal listing exists → same-portal revision;
 *    b. one matching property elsewhere has an open case → join it (cross-source),
 *       unless the details contradict it (different borrower, plot number, ...);
 *    c. otherwise open/reuse a case keyed by the portal listing.
 * 3. Linked to a property (update/reactivation) → open/reuse the property's case.
 */
export async function attachCandidateToReviewCase(
  tx: ReviewCaseClient,
  input: ReviewCaseAttachmentInput
): Promise<ReviewCaseAttachmentResult> {
  if (input.resolution === 'EXISTING_UNCHANGED') {
    const reconciledReviewCaseId = await reconcileUnchangedObservation(
      tx,
      input
    )
    await updateIngestionCandidateById(tx, input.candidateId, {
      ...(reconciledReviewCaseId
        ? { reviewCaseId: reconciledReviewCaseId }
        : {}),
      queueDisposition: 'RESOLVED'
    })
    return {
      reviewCaseId: reconciledReviewCaseId,
      queueDisposition: 'RESOLVED'
    }
  }

  const caseType = caseTypeFromResolution(
    input.resolution,
    input.crossSource ?? false
  )
  const catalogueActionIntent = catalogueIntentFromResolution(input.resolution)

  if (!input.linkedPropertyId) {
    const sourceKey = sourceIdentitySubjectKey(input.sourceId, input.record)
    if (sourceKey) {
      const portalCase = await lockPortalCase(tx, input, sourceKey)
      if (portalCase) {
        return reviseSamePortalCandidate(tx, input, portalCase)
      }
      const grouping = await resolveCrossSourceGrouping(tx, input.record)
      if (
        grouping.kind === 'one' &&
        grouping.house.openCaseId &&
        grouping.house.reviewSubjectKey
      ) {
        const target = await lockOpenReviewCaseBySubject(
          tx,
          grouping.house.reviewSubjectKey
        )
        if (target) {
          return attachPortalToExistingCase(tx, input, target)
        }
      }
      return openCaseForCrossSourceGroup(
        tx,
        input,
        sourceKey,
        grouping,
        catalogueActionIntent
      )
    }
  }

  const reviewSubjectKey = resolvePrimarySubjectKey({
    sourceId: input.sourceId,
    record: input.record,
    linkedPropertyId: input.linkedPropertyId
  })
  const resolved = await createOrReuseOpenCase(tx, input, {
    reviewSubjectKey,
    caseType,
    catalogueActionIntent,
    propertyFingerprint: matchablePropertyFingerprint(input.record),
    hasPossibleDuplicate: false
  })
  if (
    !resolved.openedNew &&
    !resolved.duplicate &&
    resolved.reviewCase.caseType !== caseType
  ) {
    await updateOpenReviewCaseType(tx, resolved.reviewCase.id, {
      caseType,
      catalogueActionIntent
    })
  }
  return queueCandidate(tx, input, resolved, reviewSubjectKey)
}

export function caseTypeFromResolution(
  resolution: ObservationResolution,
  crossSource: boolean
): ReviewCaseType {
  if (crossSource) {
    return 'CROSS_SOURCE_ENRICHMENT'
  }
  switch (resolution) {
    case 'NEW_UNLINKED':
    case 'NEW_BOOTSTRAPPED':
      return 'CREATE'
    case 'REACTIVATED':
      return 'REACTIVATION'
    default:
      return 'UPDATE'
  }
}

export function catalogueIntentFromResolution(
  resolution: ObservationResolution
): CatalogueActionIntent {
  switch (resolution) {
    case 'EXISTING_UNCHANGED':
      return 'NO_CHANGE'
    case 'NEW_UNLINKED':
    case 'NEW_BOOTSTRAPPED':
      return 'CREATE'
    default:
      return 'UPDATE'
  }
}

type ResolvedCase = {
  reviewCase: { id: string; caseType: ReviewCaseType }
  openedNew: boolean
  /** True when the incoming record adds nothing to the case. */
  duplicate: boolean
}

/**
 * Open a new case for the subject, or reuse the open one. A parallel intake that
 * creates the same case first makes this insert fail; the caller retries the
 * whole transaction, which then reuses that case.
 */
async function createOrReuseOpenCase(
  tx: ReviewCaseClient,
  input: ReviewCaseAttachmentInput,
  newCase: {
    reviewSubjectKey: string
    caseType: ReviewCaseType
    catalogueActionIntent: CatalogueActionIntent
    propertyFingerprint: string | null
    hasPossibleDuplicate: boolean
  }
): Promise<ResolvedCase> {
  const existingCase = await lockOpenReviewCaseBySubject(
    tx,
    newCase.reviewSubjectKey
  )
  if (existingCase) {
    return reuseOpenCase(tx, input, existingCase, newCase.hasPossibleDuplicate)
  }
  const created = await createOpenReviewCase(tx, {
    reviewSubjectKey: newCase.reviewSubjectKey,
    caseType: newCase.caseType,
    catalogueActionIntent: newCase.catalogueActionIntent,
    canonicalPropertyId: input.linkedPropertyId,
    propertyFingerprint: newCase.propertyFingerprint,
    hasPossibleDuplicate: newCase.hasPossibleDuplicate
  })
  return { reviewCase: created, openedNew: true, duplicate: false }
}

async function reuseOpenCase(
  tx: ReviewCaseClient,
  input: ReviewCaseAttachmentInput,
  openCase: OpenReviewCase,
  hasPossibleDuplicate: boolean
): Promise<ResolvedCase> {
  if (hasPossibleDuplicate && !openCase.hasPossibleDuplicate) {
    await updateReviewCaseById(tx, openCase.id, { hasPossibleDuplicate: true })
  }

  const latest = await findLatestQueuedObservation(
    tx,
    openCase.id,
    input.sourceId,
    input.record
  )
  const incomingObservedAt = new Date(input.record.observedAt)

  if (
    latest &&
    isExactObservationDuplicate(latest, {
      identityHash: input.identityHash,
      contentHash: input.contentHash
    })
  ) {
    if (incomingObservedAt > latest.observedAt) {
      await updateIngestionCandidateById(tx, latest.id, {
        observedAt: incomingObservedAt
      })
    }
    return { reviewCase: openCase, openedNew: false, duplicate: true }
  }

  // Delayed older observations must not replace newer queued data or reset approvals.
  if (latest && incomingObservedAt <= latest.observedAt) {
    return { reviewCase: openCase, openedNew: false, duplicate: true }
  }

  await prepareExistingCaseForNewObservation(tx, openCase, input)
  return { reviewCase: openCase, openedNew: false, duplicate: false }
}

async function queueCandidate(
  tx: ReviewCaseClient,
  input: ReviewCaseAttachmentInput,
  resolved: ResolvedCase,
  reviewSubjectKey: string
): Promise<{
  reviewCaseId: string
  queueDisposition: 'QUEUE' | 'HIDDEN_DUPLICATE'
}> {
  if (resolved.duplicate) {
    return acknowledgeDuplicateObservation(
      tx,
      input,
      resolved.reviewCase.id,
      reviewSubjectKey
    )
  }
  await updateIngestionCandidateById(tx, input.candidateId, {
    reviewCaseId: resolved.reviewCase.id,
    queueDisposition: 'QUEUE'
  })
  await recordAuditEvent(tx, {
    actorType: 'SCRAPER',
    actorScraperId: input.scraperId,
    action: resolved.openedNew
      ? 'REVIEW_CASE_OPENED'
      : 'REVIEW_CASE_OBSERVATION_ATTACHED',
    targetType: 'review_case',
    targetId: resolved.reviewCase.id,
    requestId: input.requestId,
    afterData: {
      candidateId: input.candidateId,
      disposition: 'QUEUE',
      reviewSubjectKey,
      caseType: resolved.reviewCase.caseType,
      resolution: input.resolution
    }
  })
  return { reviewCaseId: resolved.reviewCase.id, queueDisposition: 'QUEUE' }
}
