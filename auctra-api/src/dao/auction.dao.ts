import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export async function findLatestAuctionBySourceListingId(
  db: DbClient,
  sourceListingId: string
) {
  return db.auction.findFirst({
    where: { sourceListingId },
    orderBy: { updatedAt: 'desc' }
  })
}

export async function findManyAuctionsBySourceListingIds(
  db: DbClient,
  sourceListingIds: string[]
) {
  return db.auction.findMany({
    where: { sourceListingId: { in: sourceListingIds } },
    orderBy: { updatedAt: 'desc' }
  })
}

export async function createAuction(
  db: DbClient,
  data: Prisma.AuctionCreateInput
) {
  return db.auction.create({ data })
}

export async function updateAuctionById(
  db: DbClient,
  id: string,
  data: Prisma.AuctionUpdateInput
) {
  return db.auction.update({ where: { id }, data })
}

export async function updateAuctionsPropertyBySourceListingId(
  db: DbClient,
  sourceListingId: string,
  propertyId: string
) {
  return db.auction.updateMany({
    where: { sourceListingId },
    data: { propertyId }
  })
}
