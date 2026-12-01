import type { FastifyInstance } from 'fastify'
import {
  ConflictError,
  NotFoundError,
  UnprocessableEntityError
} from '../../http/errors'
import {
  archiveStaleSourceListing,
  findSourceListingById,
  findSourceListingByIdOrThrow
} from '../../dao/sourceListing.dao'
import { recordAuditEvent } from '../audit/audit.service'

export type ArchiveSourceListingInput = {
  sourceListingId: string
  actorUserId: string
  requestId: string
  version: number
  reason: string
}

export type ArchivedSourceListingOut = {
  sourceListingId: string
  status: 'ARCHIVED'
  version: number
  archivedAt: string
  archiveReason: string
}

export async function archiveSourceListing(
  fastify: FastifyInstance,
  input: ArchiveSourceListingInput
): Promise<ArchivedSourceListingOut> {
  const listing = await findSourceListingById(
    fastify.prisma,
    input.sourceListingId
  )

  if (!listing) {
    throw new NotFoundError(
      'Source listing not found',
      'SOURCE_LISTING_NOT_FOUND'
    )
  }

  if (listing.status !== 'STALE_CANDIDATE') {
    throw new UnprocessableEntityError(
      'Only STALE_CANDIDATE listings can be archived through this action',
      'SOURCE_LISTING_STATE_CONFLICT'
    )
  }

  if (listing.version !== input.version) {
    throw new ConflictError(
      'Source listing version conflict',
      'VERSION_CONFLICT'
    )
  }

  const archivedAt = new Date()

  const updated = await fastify.prisma.$transaction(async (tx) => {
    const result = await archiveStaleSourceListing(tx, {
      id: input.sourceListingId,
      version: input.version,
      archivedAt,
      archiveReason: input.reason,
      archivedById: input.actorUserId
    })

    if (result.count !== 1) {
      throw new ConflictError(
        'Source listing version conflict',
        'VERSION_CONFLICT'
      )
    }

    const row = await findSourceListingByIdOrThrow(tx, input.sourceListingId)

    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: 'SOURCE_LISTING_ARCHIVED',
      targetType: 'source_listing',
      targetId: input.sourceListingId,
      requestId: input.requestId,
      beforeData: {
        status: 'STALE_CANDIDATE',
        staleSinceRunId: listing.staleSinceRunId
      },
      afterData: {
        status: 'ARCHIVED',
        archivedAt: archivedAt.toISOString(),
        archiveReason: input.reason
      },
      reasonNote: input.reason
    })

    return row
  })

  return {
    sourceListingId: updated.id,
    status: 'ARCHIVED',
    version: updated.version,
    archivedAt: updated.archivedAt!.toISOString(),
    archiveReason: updated.archiveReason!
  }
}
