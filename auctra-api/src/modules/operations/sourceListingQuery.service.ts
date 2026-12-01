import type { Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import type {
  ListOperationsSourceListingsFilters,
  OperationsSourceListingListOut,
  OperationsSourceListingSummaryOut
} from '../../interfaces/operationsSourceListing.interface'
import {
  clampLimit,
  cursorWhereDesc,
  decodeCursor,
  pageFromRows
} from '../../http/pagination'
import {
  countSourceListings,
  findManyOperationsSourceListings,
  operationsSourceListingInclude
} from '../../dao/sourceListing.dao'

function buildWhere(
  filters: ListOperationsSourceListingsFilters,
  cursor?: string
): Prisma.SourceListingWhereInput {
  const where: Prisma.SourceListingWhereInput = {
    status: filters.status
  }

  if (filters.sourceId) {
    where.sourceId = filters.sourceId
  }

  if (filters.staleSinceRunId) {
    where.staleSinceRunId = filters.staleSinceRunId
  }

  if (filters.city) {
    where.property = { city: { equals: filters.city, mode: 'insensitive' } }
  }

  if (cursor) {
    const cursorClause = cursorWhereDesc('updatedAt', decodeCursor(cursor))
    where.AND = Array.isArray(where.AND)
      ? [...where.AND, cursorClause]
      : where.AND
        ? [where.AND, cursorClause]
        : [cursorClause]
  }

  return where
}

function toSummary(
  listing: Prisma.SourceListingGetPayload<{
    include: typeof operationsSourceListingInclude
  }>
): OperationsSourceListingSummaryOut {
  return {
    sourceListingId: listing.id,
    sourceId: listing.sourceId,
    sourceCode: listing.source.code,
    sourceRecordId: listing.sourceRecordId,
    sourceUrl: listing.sourceUrl,
    status: listing.status,
    version: listing.version,
    staleSinceRunId: listing.staleSinceRunId,
    lastSeenAt: listing.lastSeenAt.toISOString(),
    firstSeenAt: listing.firstSeenAt.toISOString(),
    property: {
      propertyId: listing.property.id,
      publicId: listing.property.publicId,
      propertyTypeCode: listing.property.propertyTypeCode,
      addressLine: listing.property.addressLine,
      city: listing.property.city,
      stateCode: listing.property.stateCode,
      title: listing.property.title
    }
  }
}

export async function listOperationsSourceListings(
  fastify: FastifyInstance,
  filters: ListOperationsSourceListingsFilters,
  options: { cursor?: string; limit?: number }
): Promise<
  OperationsSourceListingListOut & { nextCursor: string | null; limit: number }
> {
  const pageLimit = clampLimit(options.limit)
  const where = buildWhere(filters, options.cursor)

  const [total, listings] = await Promise.all([
    countSourceListings(fastify.prisma, where),
    findManyOperationsSourceListings(fastify.prisma, where, pageLimit + 1)
  ])

  const { page, nextCursor } = pageFromRows(listings, pageLimit, (listing) => ({
    sortValue: listing.updatedAt.toISOString(),
    id: listing.id
  }))

  return {
    items: page.map((listing) => toSummary(listing)),
    total,
    limit: pageLimit,
    nextCursor
  }
}
