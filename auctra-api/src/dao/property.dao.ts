import type { AuctionStatus, Prisma, PropertyStatus } from '@prisma/client'
import type { DbClient } from '../infra/db'

/** Fetch graph for public property list/detail; HTTP mapping lives in publicPropertyQuery.service.ts. */
export const publicPropertyInclude = {
  auctions: true,
  listings: {
    where: { status: 'ACTIVE' },
    include: { source: true },
    orderBy: { id: 'asc' }
  },
  documents: {
    where: { reviewStatus: 'APPROVED', isPublic: true },
    orderBy: { publicId: 'asc' }
  }
} satisfies Prisma.PropertyInclude

/** Fetch graph for publishability checks; mapping lives in propertyLifecycle.service.ts. */
export const propertyLifecycleInclude = {
  listings: true,
  auctions: true,
  documents: true
} as const

export async function findPropertyById(db: DbClient, id: string) {
  return db.property.findUnique({ where: { id } })
}

export async function findPropertyByIdOrThrow(db: DbClient, id: string) {
  return db.property.findUniqueOrThrow({ where: { id } })
}

export async function findPropertyStatusById(db: DbClient, id: string) {
  return db.property.findUnique({
    where: { id },
    select: { status: true }
  })
}

export async function findPropertyWithLifecycleRelations(
  db: DbClient,
  id: string
) {
  return db.property.findUnique({
    where: { id },
    include: propertyLifecycleInclude
  })
}

export async function findManyPropertiesByIds(db: DbClient, ids: string[]) {
  return db.property.findMany({ where: { id: { in: ids } } })
}

const publicPhotoSelect = {
  publicId: true,
  documentType: true,
  originalFilename: true,
  mimeType: true,
  byteSize: true,
  storageBucket: true,
  storageKey: true,
  isPrimary: true,
  isPublic: true,
  reviewStatus: true
} satisfies Prisma.PropertyDocumentSelect

/** Only what a public list card shows: address, current-auction inputs, one photo, source name. */
export function publicPropertyListSelect(
  auctionStatuses: readonly AuctionStatus[]
) {
  return {
    publicId: true,
    title: true,
    addressLine: true,
    locality: true,
    city: true,
    stateCode: true,
    postalCode: true,
    countryCode: true,
    propertyTypeCode: true,
    areaValue: true,
    areaUnit: true,
    possessionStatus:true,
    physicalPossessionOn: true,
    symbolicPossessionOn: true,
    auctions: {
      where: { status: { in: [...auctionStatuses] } },
      select: {
        publicId: true,
        status: true,
        auctionStartsAt: true,
        auctionEndsAt: true,
        reservePrice: true,
        currency: true,
        emdAmount: true,
        bankName: true
      }
    },
    listings: {
      where: { status: 'ACTIVE' },
      orderBy: { id: 'asc' },
      take: 1,
      select: { source: { select: { name: true } } }
    },
    documents: {
      where: {
        reviewStatus: 'APPROVED',
        isPublic: true,
        documentType: { equals: 'PHOTO', mode: 'insensitive' }
      },
      orderBy: [
        { isPrimary: { sort: 'desc', nulls: 'last' } },
        { publicId: 'asc' }
      ],
      take: 1,
      select: publicPhotoSelect
    }
  } satisfies Prisma.PropertySelect
}

export type PublicPropertyListRow = Prisma.PropertyGetPayload<{
  select: ReturnType<typeof publicPropertyListSelect>
}>

export function watchlistPropertySelect(
  auctionStatuses: readonly AuctionStatus[]
) {
  return {
    publicId: true,
    title: true,
    locality: true,
    city: true,
    stateCode: true,
    possessionStatus: true,
    areaValue: true,
    areaUnit: true,
    auctions: {
      where: { status: { in: [...auctionStatuses] } },
      select: {
        status: true,
        auctionStartsAt: true,
        reservePrice: true,
        emdAmount: true,
        bankName: true
      }
    },
    documents: {
      where: {
        reviewStatus: 'APPROVED',
        isPublic: true,
        documentType: { equals: 'PHOTO', mode: 'insensitive' }
      },
      orderBy: [
        { isPrimary: { sort: 'desc', nulls: 'last' } },
        { publicId: 'asc' }
      ],
      take: 1,
      select: publicPhotoSelect
    }
  } satisfies Prisma.PropertySelect
}

export type WatchlistPropertyRow = Prisma.PropertyGetPayload<{
  select: ReturnType<typeof watchlistPropertySelect>
}>

export async function findActivePublicPropertyByPublicId(
  db: DbClient,
  publicId: string
) {
  return db.property.findFirst({
    where: { publicId, status: 'ACTIVE' },
    include: publicPropertyInclude
  })
}

export async function findActivePropertyIdByPublicId(
  db: DbClient,
  publicId: string
) {
  return db.property.findFirst({
    where: { publicId, status: 'ACTIVE' },
    select: { id: true, publicId: true }
  })
}

export async function findPropertyIdByPublicId(db: DbClient, publicId: string) {
  return db.property.findUnique({
    where: { publicId },
    select: { id: true }
  })
}

/** Rows for scored duplicate hints, with the latest auction. */
export async function findPropertiesForMatchHint(
  db: DbClient,
  where: Prisma.PropertyWhereInput,
  take: number
) {
  return db.property.findMany({
    where,
    take,
    orderBy: { updatedAt: 'desc' },
    include: {
      auctions: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: {
          bankName: true,
          branchIfsc: true,
          reservePrice: true,
          emdAmount: true,
          auctionStartsAt: true
        }
      }
    }
  })
}

export async function createProperty(
  db: DbClient,
  data: Prisma.PropertyCreateInput
) {
  return db.property.create({ data })
}

export async function updatePropertyById(
  db: DbClient,
  id: string,
  data: Prisma.PropertyUpdateInput
) {
  return db.property.update({ where: { id }, data })
}

/** Throws P2025 when the row is no longer at this version and status. */
export async function updatePropertyByIdVersionStatus(
  db: DbClient,
  input: {
    id: string
    version: number
    status: PropertyStatus
    data: Prisma.PropertyUpdateInput
  }
) {
  return db.property.update({
    where: { id: input.id, version: input.version, status: input.status },
    data: input.data
  })
}

export async function updatePropertyByIdVersionStatuses(
  db: DbClient,
  input: {
    id: string
    version: number
    expectedStatuses: Prisma.EnumPropertyStatusFilter['in']
    data: Prisma.XOR<
      Prisma.PropertyUpdateManyMutationInput,
      Prisma.PropertyUncheckedUpdateManyInput
    >
  }
) {
  return db.property.updateMany({
    where: {
      id: input.id,
      version: input.version,
      status: { in: input.expectedStatuses }
    },
    data: input.data
  })
}

export async function findPropertyByPublicId(db: DbClient, publicId: string) {
  return db.property.findUnique({ where: { publicId } })
}

export async function findPropertyWithAuctionsByPublicId(
  db: DbClient,
  publicId: string
) {
  return db.property.findUnique({
    where: { publicId },
    include: { auctions: true }
  })
}

export async function findPropertyIdsByFingerprint(
  db: DbClient,
  propertyFingerprint: string,
  take: number
) {
  return db.property.findMany({
    where: { propertyFingerprint },
    select: { id: true },
    take
  })
}

export async function findPropertyMatchFields(db: DbClient, id: string) {
  return db.property.findUnique({
    where: { id },
    select: {
      addressLine: true,
      locality: true,
      city: true,
      stateCode: true,
      postalCode: true,
      borrowerName: true,
      ownerName: true,
      guarantorName: true,
      latitude: true,
      longitude: true,
      areaValue: true,
      areaUnit: true,
      builtUpAreaValue: true,
      builtUpAreaUnit: true,
      carpetAreaValue: true,
      carpetAreaUnit: true,
      projectName: true,
      floor: true,
      auctions: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: {
          bankName: true,
          branchIfsc: true,
          reservePrice: true,
          emdAmount: true,
          auctionStartsAt: true
        }
      }
    }
  })
}

/**
 * Transaction-scoped lock so two intakes of the same address cannot group
 * differently: the upsert holds the fingerprint's row lock until commit.
 */
export async function lockPropertyFingerprint(
  db: DbClient,
  propertyFingerprint: string
): Promise<void> {
  const lockedAt = new Date()
  await db.propertyFingerprintLock.upsert({
    where: { fingerprint: propertyFingerprint },
    create: { fingerprint: propertyFingerprint, lockedAt },
    update: { lockedAt }
  })
}
