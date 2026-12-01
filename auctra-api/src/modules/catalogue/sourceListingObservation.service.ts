import type { Prisma, SourceListing } from '@prisma/client'
import type {
  ChangeSummary,
  ObservationOutcome,
  ObservationResolution
} from '../../interfaces/catalogue.interface'
import type { ReviewCaseAttachmentHandler } from '../../interfaces/reviewCaseAttachment.interface'
import type { IngestionRecord } from '../ingestion/contracts/v1/record'
import { updateIngestionCandidateById } from '../../dao/ingestionCandidate.dao'
import { updateSourceListingById } from '../../dao/sourceListing.dao'
import { recordAuditEvent } from '../audit/audit.service'
import { hasMeaningfulChange, summarizeListingChange } from './changeTracking'
import { resolveSourceListingByIdentity } from './sourceListingIdentity.service'

export type ProcessObservationOptions = {
  attachReviewCase?: ReviewCaseAttachmentHandler
}

export type ProcessObservationInput = {
  sourceId: string
  scraperId: string
  candidateId: string
  record: IngestionRecord
  requestId: string
}

// Resolve the observation resolution based on linkage, reactivation, and content changes.
export function resolveObservationResolution(input: {
  linkage: ObservationOutcome['linkage']
  reactivated: boolean
  meaningfulChange: boolean
}): ObservationResolution {
  if (input.linkage === 'NO_MATCH') {
    return 'NEW_UNLINKED'
  }
  if (input.reactivated) {
    return 'REACTIVATED'
  }
  if (input.meaningfulChange) {
    return 'EXISTING_CHANGED'
  }
  return 'EXISTING_UNCHANGED'
}

function buildListingUpdate(
  record: IngestionRecord
): Prisma.SourceListingUpdateInput {
  return { lastSeenAt: new Date(record.observedAt) }
}

function buildOutcomeBase(
  record: IngestionRecord,
  resolution: ObservationResolution,
  input: {
    linkage: ObservationOutcome['linkage']
    linkedSourceListingId: string | null
    linkedPropertyId: string | null
    changeSummary: ChangeSummary | null
    reactivated: boolean
  }
): ObservationOutcome {
  return {
    linkage: input.linkage,
    resolution,
    linkedSourceListingId: input.linkedSourceListingId,
    linkedPropertyId: input.linkedPropertyId,
    changeSummary: input.changeSummary,
    reactivated: input.reactivated,
    recordKey: record.recordKey,
    sourceRecordId: record.sourceRecordId ?? null
  }
}

/** Handles the initial observation for a listing not yet present in the catalog. */
async function handleFirstObservation(
  tx: Prisma.TransactionClient,
  input: ProcessObservationInput,
  options: ProcessObservationOptions
): Promise<ObservationOutcome> {
  const resolution: ObservationResolution = 'NEW_UNLINKED'

  await updateIngestionCandidateById(tx, input.candidateId, {
    status: 'DRAFT',
    observationResolution: resolution
  })

  await recordAuditEvent(tx, {
    actorType: 'SCRAPER',
    actorScraperId: input.scraperId,
    action: 'CANDIDATE_OBSERVED',
    targetType: 'ingestion_candidate',
    targetId: input.candidateId,
    requestId: input.requestId,
    afterData: {
      resolution,
      linkage: 'NO_MATCH',
      recordKey: input.record.recordKey,
      sourceRecordId: input.record.sourceRecordId
    }
  })

  if (options.attachReviewCase) {
    await options.attachReviewCase(tx, {
      candidateId: input.candidateId,
      sourceId: input.sourceId,
      record: input.record,
      resolution,
      linkedPropertyId: null,
      identityHash: input.record.hashes.listingHash,
      contentHash: input.record.hashes.auctionHash,
      scraperId: input.scraperId,
      requestId: input.requestId
    })
  }

  return buildOutcomeBase(input.record, resolution, {
    linkage: 'NO_MATCH',
    linkedSourceListingId: null,
    linkedPropertyId: null,
    changeSummary: null,
    reactivated: false
  })
}

/** Handles observations for existing catalog listings, detecting changes and reactivations. */
async function handleLinkedObservation(
  tx: Prisma.TransactionClient,
  input: ProcessObservationInput,
  listing: SourceListing,
  options: ProcessObservationOptions
): Promise<ObservationOutcome> {
  const changeSummary = summarizeListingChange({
    observedAt: input.record.observedAt,
    previousIdentityHash: listing.identityHash,
    previousContentHash: listing.contentHash,
    nextIdentityHash: input.record.hashes.listingHash,
    nextContentHash: input.record.hashes.auctionHash
  })

  const reactivated =
    listing.status === 'ARCHIVED' || listing.status === 'STALE_CANDIDATE'
  const meaningfulChange = hasMeaningfulChange(changeSummary)
  const resolution = resolveObservationResolution({
    linkage: 'LINKED',
    reactivated,
    meaningfulChange
  })

  await updateSourceListingById(
    tx,
    listing.id,
    buildListingUpdate(input.record)
  )

  const candidateStatus =
    resolution === 'EXISTING_UNCHANGED' ? 'APPROVED' : 'DRAFT'

  await updateIngestionCandidateById(tx, input.candidateId, {
    status: candidateStatus,
    linkedSourceListing: { connect: { id: listing.id } },
    linkedProperty: listing.propertyId
      ? { connect: { id: listing.propertyId } }
      : { disconnect: true },
    observationResolution: resolution
  })

  if (resolution === 'EXISTING_UNCHANGED') {
    await recordAuditEvent(tx, {
      actorType: 'SCRAPER',
      actorScraperId: input.scraperId,
      action: 'CANDIDATE_AUTO_ACKNOWLEDGED',
      targetType: 'ingestion_candidate',
      targetId: input.candidateId,
      requestId: input.requestId,
      afterData: {
        resolution,
        decision: 'NO_CHANGE',
        recordKey: input.record.recordKey,
        sourceRecordId: input.record.sourceRecordId,
        sourceListingId: listing.id,
        propertyId: listing.propertyId,
        observedAt: input.record.observedAt
      }
    })
  }

  if (meaningfulChange) {
    await recordAuditEvent(tx, {
      actorType: 'SCRAPER',
      actorScraperId: input.scraperId,
      action: 'SOURCE_LISTING_OBSERVATION_CHANGED',
      targetType: 'source_listing',
      targetId: listing.id,
      requestId: input.requestId,
      beforeData: {
        identityHash: listing.identityHash,
        contentHash: listing.contentHash,
        status: listing.status
      },
      afterData: {
        resolution,
        identityHash: input.record.hashes.listingHash,
        contentHash: input.record.hashes.auctionHash,
        changeSummary,
        reactivated
      }
    })
  }

  if (reactivated) {
    await recordAuditEvent(tx, {
      actorType: 'SCRAPER',
      actorScraperId: input.scraperId,
      action: 'SOURCE_LISTING_REACTIVATED',
      targetType: 'source_listing',
      targetId: listing.id,
      requestId: input.requestId,
      beforeData: { status: listing.status },
      afterData: {
        resolution,
        status: 'ACTIVE',
        observedAt: input.record.observedAt,
        staged: true
      }
    })
  }

  if (options.attachReviewCase) {
    await options.attachReviewCase(tx, {
      candidateId: input.candidateId,
      sourceId: input.sourceId,
      record: input.record,
      resolution,
      linkedPropertyId: listing.propertyId,
      identityHash: input.record.hashes.listingHash,
      contentHash: input.record.hashes.auctionHash,
      scraperId: input.scraperId,
      requestId: input.requestId
    })
  }

  return buildOutcomeBase(input.record, resolution, {
    linkage: 'LINKED',
    linkedSourceListingId: listing.id,
    linkedPropertyId: listing.propertyId,
    changeSummary,
    reactivated
  })
}

/** Resolves listing identity and routes observation to first-time or linked processing. */
export async function processObservation(
  tx: Prisma.TransactionClient,
  input: ProcessObservationInput,
  options: ProcessObservationOptions = {}
): Promise<ObservationOutcome> {
  const listing = await resolveSourceListingByIdentity(
    tx,
    input.sourceId,
    input.record
  )
  if (!listing) {
    return handleFirstObservation(tx, input, options)
  }
  return handleLinkedObservation(tx, input, listing, options)
}
