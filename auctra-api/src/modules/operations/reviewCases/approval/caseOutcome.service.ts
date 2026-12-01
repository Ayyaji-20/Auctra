import type { Prisma } from '@prisma/client'
import { ConflictError } from '../../../../http/errors'
import type { ApprovalDocumentDecision } from '../../../../schemas/approvalDocuments'
import { recordAuditEvent } from '../../../audit/audit.service'
import type { IngestionRecord } from '../../../ingestion/contracts/v1/record'
import { findPropertyById } from '../../../../dao/property.dao'
import { findSourceListingById } from '../../../../dao/sourceListing.dao'
import { updateAuctionsPropertyBySourceListingId } from '../../../../dao/auction.dao'
import {
  updateOpenReviewCaseByIdAndVersion,
  updateReviewCaseById
} from '../../../../dao/reviewCase.dao'
import { updateIngestionCandidates } from '../../../../dao/ingestionCandidate.dao'
import {
  applyCatalogueDecisionByAction,
  materializeSourceListingForProperty,
  persistDocumentsForApproval,
  type CatalogueDecisionAction,
  type CatalogueLinks
} from './catalogueWrite.service'
import { buildRecordForRevalidation } from '../../candidates/candidateEffectiveData'
import type { LoadedReviewCase } from '../reviewCaseQuery.service'
import { queuedCandidates } from '../reviewCaseEditGuard'
import { materializedPairBinding } from '../../properties/pairCatalogueBinding'

type ReviewCandidate = LoadedReviewCase['candidates'][number]
type DecisionAuditInput = {
  actorUserId: string
  requestId: string
  reasonCode?: string
  reasonNote?: string
}

async function claimReviewCase(
  tx: Prisma.TransactionClient,
  input: {
    reviewCaseId: string
    version: number
    status: 'APPROVED' | 'REJECTED'
    canonicalPropertyId?: string
  }
): Promise<void> {
  const updated = await updateOpenReviewCaseByIdAndVersion(
    tx,
    input.reviewCaseId,
    input.version,
    {
      status: input.status,
      ...(input.canonicalPropertyId
        ? { canonicalPropertyId: input.canonicalPropertyId }
        : {}),
      closedAt: new Date(),
      version: { increment: 1 }
    }
  )

  if (updated.count === 0) {
    throw new ConflictError('Review case version conflict', 'VERSION_CONFLICT')
  }
}

export async function rejectReviewCaseTransaction(
  tx: Prisma.TransactionClient,
  input: {
    reviewCase: LoadedReviewCase
    version: number
  } & DecisionAuditInput
): Promise<void> {
  await claimReviewCase(tx, {
    reviewCaseId: input.reviewCase.id,
    version: input.version,
    status: 'REJECTED'
  })

  const queued = queuedCandidates(input.reviewCase.candidates)
  const candidatesUpdated = await updateIngestionCandidates(
    tx,
    {
      reviewCaseId: input.reviewCase.id,
      queueDisposition: 'QUEUE',
      OR: queued.map((candidate) => ({
        id: candidate.id,
        version: candidate.version
      }))
    },
    {
      status: 'REJECTED',
      queueDisposition: 'RESOLVED',
      version: { increment: 1 }
    }
  )
  if (candidatesUpdated.count !== queued.length) {
    throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
  }

  await recordAuditEvent(tx, {
    actorType: 'HUMAN',
    actorUserId: input.actorUserId,
    action: 'REVIEW_CASE_REJECTED',
    targetType: 'review_case',
    targetId: input.reviewCase.id,
    requestId: input.requestId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote ?? null
  })
}

async function applyCatalogueDecision(
  tx: Prisma.TransactionClient,
  input: {
    reviewCase: LoadedReviewCase
    primaryCandidate: ReviewCandidate
    record: IngestionRecord
    requestedPropertyId?: string
    actorUserId: string
    documents?: ApprovalDocumentDecision[]
  }
): Promise<CatalogueLinks> {
  const { reviewCase, primaryCandidate, record } = input
  const linkedProperty = primaryCandidate.linkedPropertyId
    ? await findPropertyById(tx, primaryCandidate.linkedPropertyId)
    : null
  const linkedSourceListing = primaryCandidate.linkedSourceListingId
    ? await findSourceListingById(tx, primaryCandidate.linkedSourceListingId)
    : null
  const propertyId =
    input.requestedPropertyId ??
    reviewCase.canonicalPropertyId ??
    primaryCandidate.linkedPropertyId
  const context = {
    sourceId: primaryCandidate.batch.crawlRun.sourceId,
    linkedProperty,
    linkedSourceListing,
    linkedPropertyId: primaryCandidate.linkedPropertyId,
    linkedSourceListingId: primaryCandidate.linkedSourceListingId,
    observationResolution: primaryCandidate.observationResolution
  }

  let action: CatalogueDecisionAction = 'CREATE_NEW'
  let resolvedPropertyId: string | undefined
  let resolvedSourceListingId: string | undefined

  if (
    reviewCase.catalogueActionIntent === 'NO_CHANGE' &&
    primaryCandidate.linkedPropertyId &&
    primaryCandidate.linkedSourceListingId
  ) {
    action = 'CONFIRM_NO_CHANGE'
  } else if (
    reviewCase.catalogueActionIntent === 'CREATE' &&
    !propertyId &&
    !primaryCandidate.linkedPropertyId
  ) {
    action = 'CREATE_NEW'
  } else if (propertyId) {
    action = 'LINK_EXISTING'
    resolvedPropertyId = propertyId
    resolvedSourceListingId =
      primaryCandidate.linkedSourceListingId ?? undefined
  }

  return applyCatalogueDecisionByAction(tx, {
    action,
    ctx: context,
    record,
    actorUserId: input.actorUserId,
    propertyId: resolvedPropertyId,
    sourceListingId: resolvedSourceListingId,
    documents: input.documents
  })
}

async function materializeAdditionalSourceListings(
  tx: Prisma.TransactionClient,
  input: {
    reviewCase: LoadedReviewCase
    primaryCandidate: ReviewCandidate
    propertyId: string
    actorUserId: string
    documents?: ApprovalDocumentDecision[]
  }
): Promise<Map<string, string>> {
  const listingIds = new Map<string, string>()

  for (const candidate of input.reviewCase.candidates) {
    if (
      candidate.id === input.primaryCandidate.id ||
      candidate.queueDisposition !== 'QUEUE'
    ) {
      continue
    }

    const record = buildRecordForRevalidation(
      candidate.rawData,
      candidate.normalizedData,
      candidate.correctedData
    )
    const listing = await materializeSourceListingForProperty(
      tx,
      {
        sourceId: candidate.batch.crawlRun.sourceId,
        linkedProperty: candidate.linkedProperty,
        linkedSourceListing: candidate.linkedSourceListing,
        linkedPropertyId: candidate.linkedPropertyId,
        linkedSourceListingId: candidate.linkedSourceListingId,
        observationResolution: candidate.observationResolution
      },
      record,
      input.propertyId,
      candidate.linkedSourceListingId ?? undefined,
      input.actorUserId,
      { allowPropertyRelink: true }
    )
    await updateAuctionsPropertyBySourceListingId(
      tx,
      listing.id,
      input.propertyId
    )
    await persistDocumentsForApproval(
      tx,
      record,
      input.propertyId,
      listing.id,
      input.actorUserId,
      input.documents
    )
    listingIds.set(candidate.id, listing.id)
  }

  return listingIds
}

export async function approveReviewCaseTransaction(
  tx: Prisma.TransactionClient,
  input: {
    reviewCase: LoadedReviewCase
    primaryCandidate: ReviewCandidate
    record: IngestionRecord
    requestedPropertyId?: string
    documents?: ApprovalDocumentDecision[]
  } & DecisionAuditInput
): Promise<CatalogueLinks> {
  await claimReviewCase(tx, {
    reviewCaseId: input.reviewCase.id,
    version: input.reviewCase.version,
    status: 'APPROVED'
  })

  const links = await applyCatalogueDecision(tx, input)
  const additionalListingIds = await materializeAdditionalSourceListings(tx, {
    reviewCase: input.reviewCase,
    primaryCandidate: input.primaryCandidate,
    propertyId: links.propertyId,
    actorUserId: input.actorUserId,
    documents: input.documents
  })

  await updateReviewCaseById(tx, input.reviewCase.id, {
    canonicalPropertyId: links.propertyId
  })

  const queued = queuedCandidates(input.reviewCase.candidates)
  const candidatesUpdated = await updateIngestionCandidates(
    tx,
    {
      reviewCaseId: input.reviewCase.id,
      queueDisposition: 'QUEUE',
      OR: queued.map((candidate) => ({
        id: candidate.id,
        version: candidate.version
      }))
    },
    {
      status: 'APPROVED',
      queueDisposition: 'RESOLVED',
      linkedPropertyId: links.propertyId,
      version: { increment: 1 }
    }
  )
  if (candidatesUpdated.count !== queued.length) {
    throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
  }
  const primaryUpdated = await updateIngestionCandidates(
    tx,
    {
      id: input.primaryCandidate.id,
      version: input.primaryCandidate.version + 1
    },
    { linkedSourceListingId: links.sourceListingId }
  )
  if (primaryUpdated.count !== 1) {
    throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
  }
  for (const [candidateId, sourceListingId] of additionalListingIds) {
    const candidate = input.reviewCase.candidates.find(
      (entry) => entry.id === candidateId
    )!
    const additionalUpdated = await updateIngestionCandidates(
      tx,
      { id: candidateId, version: candidate.version + 1 },
      { linkedSourceListingId: sourceListingId }
    )
    if (additionalUpdated.count !== 1) {
      throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
    }
  }

  const approvalRecord = {
    propertyId: links.propertyId,
    sourceListingId: links.sourceListingId,
    auctionId: links.auctionId,
    ...(await materializedPairBinding(
      tx,
      input.reviewCase.id,
      input.reviewCase.approvalCycle,
      links
    ))
  }
  await updateReviewCaseById(tx, input.reviewCase.id, { approvalRecord })
  await recordAuditEvent(tx, {
    actorType: 'HUMAN',
    actorUserId: input.actorUserId,
    action: 'REVIEW_CASE_APPROVED',
    targetType: 'review_case',
    targetId: input.reviewCase.id,
    requestId: input.requestId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote ?? null,
    afterData: {
      ...approvalRecord,
      version: input.reviewCase.version + 1
    } as Prisma.InputJsonValue
  })

  return links
}
