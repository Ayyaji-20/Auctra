import type {
  ObservationResolution,
  Prisma,
  SourceListing
} from '@prisma/client'
import {
  ConflictError,
  UnprocessableEntityError
} from '../../../../http/errors'
import { isPrismaUniqueConstraintError } from '../../../../infra/prismaErrors'
import type { IngestionRecord } from '../../../ingestion/contracts/v1/record'
import {
  listingCreateDataFromRecord,
  listingUpdateDataFromRecord
} from '../../../catalogue/catalogueMaterialization'
import { resolveSourceListingByIdentity } from '../../../catalogue/sourceListingIdentity.service'
import {
  createSourceListing,
  findSourceListingById,
  updateSourceListingById
} from '../../../../dao/sourceListing.dao'
import type { CandidateApprovalContext } from './candidateApprovalContext'

export function reactivationListingPatch(
  observationResolution: ObservationResolution | null
): Prisma.SourceListingUpdateInput {
  if (observationResolution !== 'REACTIVATED') {
    return {}
  }

  return {
    status: 'ACTIVE',
    archivedAt: null,
    archiveReason: null,
    archivedBy: { disconnect: true },
    staleSinceRun: { disconnect: true }
  }
}

async function resolveListingForLinkExisting(
  tx: Prisma.TransactionClient,
  ctx: CandidateApprovalContext,
  record: IngestionRecord,
  propertyId: string,
  sourceListingId: string | undefined,
  actorUserId: string,
  options: { allowPropertyRelink?: boolean } = {}
) {
  if (sourceListingId) {
    const listing = await findSourceListingById(tx, sourceListingId)
    if (!listing) {
      throw new UnprocessableEntityError(
        'Specified source listing does not exist',
        'CANDIDATE_DECISION_INVALID'
      )
    }
    if (listing.propertyId !== propertyId) {
      if (!options.allowPropertyRelink) {
        throw new UnprocessableEntityError(
          'sourceListingId does not belong to the specified property',
          'CANDIDATE_DECISION_INVALID'
        )
      }
      return updateSourceListingById(tx, listing.id, {
        property: { connect: { id: propertyId } }
      })
    }
    return listing
  }

  const existingListing = await resolveSourceListingByIdentity(
    tx,
    ctx.sourceId,
    record
  )

  if (existingListing) {
    if (existingListing.propertyId !== propertyId) {
      if (!options.allowPropertyRelink) {
        throw new UnprocessableEntityError(
          'Listing identity is linked to a different property',
          'CANDIDATE_DECISION_INVALID'
        )
      }
      return updateSourceListingById(tx, existingListing.id, {
        property: { connect: { id: propertyId } }
      })
    }
    return existingListing
  }

  try {
    return await createSourceListing(
      tx,
      listingCreateDataFromRecord(record, propertyId, ctx.sourceId, actorUserId)
    )
  } catch (error) {
    // A parallel approval created this listing first. Postgres has aborted the
    // transaction, so answer 409; a retry finds the listing and links it.
    if (isPrismaUniqueConstraintError(error)) {
      throw new ConflictError(
        'A source listing with this identity already exists',
        'SOURCE_LISTING_ALREADY_EXISTS'
      )
    }
    throw error
  }
}

export async function materializeSourceListingForProperty(
  tx: Prisma.TransactionClient,
  ctx: CandidateApprovalContext,
  record: IngestionRecord,
  propertyId: string,
  sourceListingId: string | undefined,
  actorUserId: string,
  options: { allowPropertyRelink?: boolean } = {}
): Promise<SourceListing> {
  const listing = await resolveListingForLinkExisting(
    tx,
    ctx,
    record,
    propertyId,
    sourceListingId,
    actorUserId,
    options
  )

  return updateSourceListingById(tx, listing.id, {
    ...listingUpdateDataFromRecord(record, actorUserId),
    ...reactivationListingPatch(ctx.observationResolution)
  })
}
