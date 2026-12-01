import { Prisma, PropertyStatus } from '@prisma/client'
import type { DbClient } from '../infra/db'
import type { NewsletterCriterionFilters } from '../schemas/newsletter'

export type MatchedPropertyCandidate = {
  id: string
  publicId: string
  title: string | null
  city: string
  locality: string | null
  propertyTypeCode: string
  publicSnapshotVersion: number
  status: string
  rooms: number | null
  reservePrice: Prisma.Decimal | null
  auctionStartsAt: Date | null
  photoUrls: string[]
}

export async function searchPropertiesOnReplica(
  db: DbClient,
  filters: NewsletterCriterionFilters,
  limit: number = 25
): Promise<MatchedPropertyCandidate[]> {
  const whereClause: Prisma.PropertyWhereInput = {
    status: PropertyStatus.ACTIVE,
    publishedAt: { not: null },
    unpublishedAt: null
  }

  if (filters.city) {
    whereClause.city = {
      contains: filters.city.trim(),
      mode: 'insensitive'
    }
  }

  if (filters.stateCode) {
    whereClause.stateCode = {
      equals: filters.stateCode.trim(),
      mode: 'insensitive'
    }
  }

  if (filters.locality) {
    whereClause.locality = {
      contains: filters.locality.trim(),
      mode: 'insensitive'
    }
  }

  if (filters.propertyType) {
    whereClause.propertyTypeCode = filters.propertyType.trim()
  }

  if (filters.assetClass) {
    whereClause.assetClass = filters.assetClass
  }

  if (filters.rooms !== undefined && filters.rooms !== null) {
    whereClause.rooms = { gte: filters.rooms }
  }

  if (filters.furnishing) {
    whereClause.furnishing = {
      equals: filters.furnishing.trim(),
      mode: 'insensitive'
    }
  }

  const auctionWhere: Prisma.AuctionWhereInput = {
    status: { not: 'CANCELLED' }
  }

  if (
    filters.reservePriceMin !== undefined ||
    filters.reservePriceMax !== undefined
  ) {
    auctionWhere.reservePrice = {
      ...(filters.reservePriceMin !== undefined && {
        gte: new Prisma.Decimal(filters.reservePriceMin)
      }),
      ...(filters.reservePriceMax !== undefined && {
        lte: new Prisma.Decimal(filters.reservePriceMax)
      })
    }
  }

  if (filters.upcomingOnly) {
    auctionWhere.auctionStartsAt = { gte: new Date() }
  }

  whereClause.auctions = {
    some: auctionWhere
  }

  const properties = await db.property.findMany({
    where: whereClause,
    include: {
      auctions: {
        where: auctionWhere,
        orderBy: { auctionStartsAt: 'asc' },
        take: 1
      },
      documents: {
        where: { isPublic: true },
        take: 2,
        select: { storageBucket: true, storageKey: true }
      }
    },
    take: limit
  })

  return properties.map((p) => {
    const activeAuction = p.auctions[0]
    return {
      id: p.id,
      publicId: p.publicId,
      title: p.title || `${p.propertyTypeCode} in ${p.city}`,
      city: p.city,
      locality: p.locality,
      propertyTypeCode: p.propertyTypeCode,
      publicSnapshotVersion: p.publicSnapshotVersion,
      status: p.status,
      rooms: p.rooms,
      reservePrice: activeAuction ? activeAuction.reservePrice : null,
      auctionStartsAt: activeAuction ? activeAuction.auctionStartsAt : null,
      photoUrls: p.documents.map((d) => `/${d.storageBucket}/${d.storageKey}`)
    }
  })
}
