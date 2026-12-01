import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

/** Fetch graph for admin catalogue list/detail; mapping lives in operations/catalogue/catalogueQuery.service.ts. */
export const propertyCatalogueInclude = {
  auctions: { orderBy: { auctionStartsAt: 'asc' as const } },
  listings: {
    include: { source: true },
    orderBy: { lastSeenAt: 'desc' as const }
  },
  documents: { orderBy: { createdAt: 'desc' as const } },
  reviewCases: {
    include: {
      approvalSteps: {
        include: {
          group: { select: { name: true } },
          decidedBy: { select: { displayName: true } }
        },
        orderBy: [{ cycle: 'desc' as const }, { level: 'asc' as const }]
      }
    }
  }
} satisfies Prisma.PropertyInclude

export const auctionCatalogueInclude = {
  property: { include: propertyCatalogueInclude },
  sourceListing: { include: { source: true } }
} satisfies Prisma.AuctionInclude

const catalogueListReviewCaseSelect = {
  id: true,
  status: true,
  closedAt: true,
  createdAt: true,
  awaitingPublishAt: true,
  approvalSteps: { select: { cycle: true, level: true, status: true } }
} satisfies Prisma.ReviewCaseSelect

/** Only what a catalogue list row shows; detail pages use propertyCatalogueInclude. */
export const propertyCatalogueListInclude = {
  auctions: {
    select: { auctionStartsAt: true, bankName: true },
    orderBy: { auctionStartsAt: 'asc' as const }
  },
  reviewCases: { select: catalogueListReviewCaseSelect }
} satisfies Prisma.PropertyInclude

export const auctionCatalogueListInclude = {
  property: {
    select: {
      id: true,
      publicId: true,
      referenceNumber: true,
      title: true,
      addressLine: true,
      city: true,
      reviewCases: { select: catalogueListReviewCaseSelect }
    }
  },
  sourceListing: { select: { source: { select: { code: true } } } }
} satisfies Prisma.AuctionInclude

export async function findCatalogueListPropertiesByIds(
  db: DbClient,
  ids: string[]
) {
  return db.property.findMany({
    where: { id: { in: ids } },
    include: propertyCatalogueListInclude
  })
}

export async function findCataloguePropertyByPublicId(
  db: DbClient,
  publicId: string
) {
  return db.property.findUnique({
    where: { publicId },
    include: propertyCatalogueInclude
  })
}

export async function findCatalogueAuctionByPublicId(
  db: DbClient,
  publicId: string
) {
  return db.auction.findUnique({
    where: { publicId },
    include: auctionCatalogueInclude
  })
}
