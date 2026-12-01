import type { CandidateStatus, PrismaClient } from '@prisma/client'
import type {
  ChangeSummary,
  ObservationResolution
} from '../../../interfaces/catalogue.interface'
import type { OperationsCandidateChangeFlags } from '../../../interfaces/operationsCandidate.interface'
import {
  getLatestObservationAuditForCandidate,
  getLatestObservationAuditForListing,
  parseResolutionFromAudit
} from '../../audit/auditQuery.service'
import { summarizeListingChange } from '../../catalogue/changeTracking'

/**
 * Read side of "what did this observation do to its source listing?"
 * The list uses the stored values only; the detail view also consults audit events.
 */

export function computeChangeFlagsFromListing(
  listing: { identityHash: string | null; contentHash: string | null },
  candidate: { identityHash: string | null; contentHash: string | null }
): OperationsCandidateChangeFlags | null {
  if (!candidate.identityHash || !candidate.contentHash) {
    return null
  }
  const summary = summarizeListingChange({
    observedAt: new Date().toISOString(),
    previousIdentityHash: listing.identityHash,
    previousContentHash: listing.contentHash,
    nextIdentityHash: candidate.identityHash,
    nextContentHash: candidate.contentHash
  })
  return {
    identityChanged: summary.identityChanged,
    contentChanged: summary.contentChanged
  }
}

/**
 * Read-path helper: derives display resolution from stored column, audit, and linkage.
 * NEW_BOOTSTRAPPED is computed here and is not a stored write-path value.
 */
export function deriveObservationResolution(input: {
  storedResolution: ObservationResolution | null
  linkage: 'LINKED' | 'NO_MATCH'
  changeFlags: OperationsCandidateChangeFlags | null
  status: CandidateStatus
  candidateAuditResolution: ObservationResolution | null
  listingAuditResolution: ObservationResolution | null
  listingReactivated?: boolean
}): ObservationResolution | null {
  if (input.storedResolution) {
    return input.storedResolution
  }

  const auditResolution =
    input.candidateAuditResolution ?? input.listingAuditResolution
  if (auditResolution) {
    return auditResolution
  }

  if (input.linkage === 'NO_MATCH') {
    return 'NEW_UNLINKED'
  }
  if (input.changeFlags?.identityChanged || input.changeFlags?.contentChanged) {
    return 'EXISTING_CHANGED'
  }
  if (input.status === 'APPROVED') {
    return 'EXISTING_UNCHANGED'
  }
  if (input.listingReactivated) {
    return 'REACTIVATED'
  }
  if (
    input.linkage === 'LINKED' &&
    input.status === 'DRAFT' &&
    input.changeFlags &&
    !input.changeFlags.identityChanged &&
    !input.changeFlags.contentChanged
  ) {
    return 'NEW_BOOTSTRAPPED'
  }
  return null
}

type ObservationCandidate = {
  id: string
  status: CandidateStatus
  observationResolution: ObservationResolution | null
  identityHash: string | null
  contentHash: string | null
  observedAt: Date
  linkedSourceListingId: string | null
  linkedSourceListing: {
    identityHash: string | null
    contentHash: string | null
  } | null
}

export async function resolveCandidateObservation(
  prisma: PrismaClient,
  candidate: ObservationCandidate,
  linkage: 'LINKED' | 'NO_MATCH'
) {
  const candidateAudit = await getLatestObservationAuditForCandidate(
    prisma,
    candidate.id
  )
  const listingAudit = candidate.linkedSourceListingId
    ? await getLatestObservationAuditForListing(
        prisma,
        candidate.linkedSourceListingId
      )
    : null

  const listingAfterData =
    listingAudit?.afterData && typeof listingAudit.afterData === 'object'
      ? (listingAudit.afterData as {
          changeSummary?: ChangeSummary
          resolution?: ObservationResolution
        })
      : null

  let changeSummary: ChangeSummary | null =
    listingAfterData?.changeSummary ?? null
  if (
    !changeSummary &&
    candidate.linkedSourceListing &&
    candidate.identityHash &&
    candidate.contentHash
  ) {
    changeSummary = summarizeListingChange({
      observedAt: candidate.observedAt.toISOString(),
      previousIdentityHash: candidate.linkedSourceListing.identityHash,
      previousContentHash: candidate.linkedSourceListing.contentHash,
      nextIdentityHash: candidate.identityHash,
      nextContentHash: candidate.contentHash
    })
  }

  const changeFlags =
    candidate.linkedSourceListing &&
    candidate.identityHash &&
    candidate.contentHash
      ? computeChangeFlagsFromListing(candidate.linkedSourceListing, candidate)
      : null

  const resolution = deriveObservationResolution({
    storedResolution: candidate.observationResolution,
    linkage,
    changeFlags,
    status: candidate.status,
    candidateAuditResolution: parseResolutionFromAudit(
      candidateAudit?.afterData
    ),
    listingAuditResolution: parseResolutionFromAudit(listingAudit?.afterData),
    listingReactivated: listingAudit?.action === 'SOURCE_LISTING_REACTIVATED'
  })

  return {
    resolution,
    changeSummary,
    latestAuditAction: candidateAudit?.action ?? listingAudit?.action ?? null
  }
}
