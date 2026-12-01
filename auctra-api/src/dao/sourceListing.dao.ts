import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

/** Fetch graph for listOperationsSourceListings; HTTP mapping lives in operations/sourceListingQuery.service.ts. */
export const operationsSourceListingInclude = {
  source: true,
  property: {
    select: {
      id: true,
      publicId: true,
      propertyTypeCode: true,
      addressLine: true,
      city: true,
      stateCode: true,
      title: true
    }
  }
} as const

export async function findSourceListingBySourceRecordId(
  db: DbClient,
  sourceId: string,
  sourceRecordId: string
) {
  return db.sourceListing.findFirst({
    where: { sourceId, sourceRecordId }
  })
}

export async function findSourceListingByFallbackFingerprint(
  db: DbClient,
  sourceId: string,
  fallbackIdentityHash: string
) {
  return db.sourceListing.findFirst({
    where: {
      sourceId,
      sourceRecordId: null,
      fallbackIdentityHash
    }
  })
}

export async function findSourceListingById(db: DbClient, id: string) {
  return db.sourceListing.findUnique({ where: { id } })
}

export async function findSourceListingByIdOrThrow(db: DbClient, id: string) {
  return db.sourceListing.findUniqueOrThrow({ where: { id } })
}

export async function findManySourceListingsByIds(db: DbClient, ids: string[]) {
  return db.sourceListing.findMany({ where: { id: { in: ids } } })
}

export async function countSourceListings(
  db: DbClient,
  where: Prisma.SourceListingWhereInput
) {
  return db.sourceListing.count({ where })
}

export async function findManyOperationsSourceListings(
  db: DbClient,
  where: Prisma.SourceListingWhereInput,
  take: number
) {
  return db.sourceListing.findMany({
    where,
    include: operationsSourceListingInclude,
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take
  })
}

export async function createSourceListing(
  db: DbClient,
  data: Prisma.SourceListingCreateInput
) {
  return db.sourceListing.create({ data })
}

export async function updateSourceListingById(
  db: DbClient,
  id: string,
  data: Prisma.SourceListingUpdateInput
) {
  return db.sourceListing.update({ where: { id }, data })
}

export async function findActiveListingsInScope(
  db: DbClient,
  where: Prisma.SourceListingWhereInput
) {
  return db.sourceListing.findMany({
    where,
    select: {
      id: true,
      sourceRecordId: true,
      fallbackIdentityHash: true
    }
  })
}

export async function markActiveListingsStale(
  db: DbClient,
  listingIds: string[],
  staleSinceRunId: string
) {
  return db.sourceListing.updateMany({
    where: {
      id: { in: listingIds },
      status: 'ACTIVE'
    },
    data: {
      status: 'STALE_CANDIDATE',
      staleSinceRunId,
      version: { increment: 1 }
    }
  })
}

export async function findMarkedStaleListingIds(
  db: DbClient,
  listingIds: string[],
  staleSinceRunId: string
) {
  return db.sourceListing.findMany({
    where: {
      id: { in: listingIds },
      status: 'STALE_CANDIDATE',
      staleSinceRunId
    },
    select: { id: true }
  })
}

export async function archiveStaleSourceListing(
  db: DbClient,
  input: {
    id: string
    version: number
    archivedAt: Date
    archiveReason: string
    archivedById: string
  }
) {
  return db.sourceListing.updateMany({
    where: {
      id: input.id,
      version: input.version,
      status: 'STALE_CANDIDATE'
    },
    data: {
      status: 'ARCHIVED',
      archivedAt: input.archivedAt,
      archiveReason: input.archiveReason,
      archivedById: input.archivedById,
      version: { increment: 1 }
    }
  })
}
