import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { SUPER_ADMIN_EMAIL } from '../../src/modules/access/superAdmin'

export async function createTestProperty(
  prisma: PrismaClient,
  adminId: string,
  overrides: Partial<Prisma.PropertyCreateInput> = {}
) {
  return prisma.property.create({
    data: {
      propertyTypeCode: 'RESIDENTIAL',
      addressLine: '12 MG Road',
      city: 'Bengaluru',
      stateCode: 'KA',
      postalCode: '560001',
      title: 'Test property',
      createdBy: { connect: { id: adminId } },
      updatedBy: { connect: { id: adminId } },
      ...overrides
    }
  })
}

export async function createTestSourceListing(
  prisma: PrismaClient,
  input: {
    adminId: string
    propertyId: string
    sourceId: string
    sourceRecordId?: string | null
    fallbackIdentityHash?: string
  },
  overrides: Partial<Prisma.SourceListingCreateInput> = {}
) {
  const now = new Date('2026-08-15T08:30:00Z')
  const sourceRecordId =
    input.sourceRecordId === undefined
      ? `BN-${randomUUID().slice(0, 8)}`
      : input.sourceRecordId
  const listingKey = sourceRecordId ?? input.fallbackIdentityHash ?? 'unknown'

  return prisma.sourceListing.create({
    data: {
      source: { connect: { id: input.sourceId } },
      property: { connect: { id: input.propertyId } },
      sourceRecordId,
      fallbackIdentityHash: input.fallbackIdentityHash ?? null,
      sourceUrl: `https://baanknet.example/listings/${listingKey}`,
      identityHash: 'a'.repeat(64),
      contentHash: 'b'.repeat(64),
      firstSeenAt: now,
      lastSeenAt: now,
      createdBy: { connect: { id: input.adminId } },
      updatedBy: { connect: { id: input.adminId } },
      ...overrides
    }
  })
}

export async function createTestAuction(
  prisma: PrismaClient,
  input: {
    propertyId: string
    sourceListingId: string
    sourceAuctionId?: string
  },
  overrides: Partial<Prisma.AuctionCreateInput> = {}
) {
  return prisma.auction.create({
    data: {
      property: { connect: { id: input.propertyId } },
      sourceListing: { connect: { id: input.sourceListingId } },
      sourceAuctionId:
        input.sourceAuctionId ?? `AUC-${randomUUID().slice(0, 8)}`,
      reservePrice: '1500000.00',
      emdAmount: '150000.00',
      auctionStartsAt: new Date('2026-09-01T10:00:00Z'),
      auctionEndsAt: new Date('2026-09-02T10:00:00Z'),
      ...overrides
    }
  })
}

export async function getBaanknetSourceId(
  prisma: PrismaClient
): Promise<string> {
  const existing = await prisma.source.findUnique({
    where: { code: 'BAANKNET' },
    select: { id: true }
  })
  if (existing) {
    return existing.id
  }

  const actor = await prisma.user.findFirstOrThrow({
    where: { email: SUPER_ADMIN_EMAIL },
    select: { id: true }
  })
  const source = await prisma.source.upsert({
    where: { code: 'BAANKNET' },
    update: {},
    create: {
      code: 'BAANKNET',
      name: 'BAANKNET',
      baseUrl: 'https://www.baanknet.com',
      createdById: actor.id,
      updatedById: actor.id
    }
  })
  return source.id
}

export async function getSecondTestSourceId(
  prisma: PrismaClient,
  adminId: string
): Promise<string> {
  const code = `TESTSRC-${randomUUID().slice(0, 8).toUpperCase()}`
  const source = await prisma.source.create({
    data: {
      code,
      name: `Test source ${code}`,
      baseUrl: 'https://example.invalid',
      createdById: adminId,
      updatedById: adminId
    }
  })
  return source.id
}

export async function seedApprovedListing(
  prisma: PrismaClient,
  adminId: string,
  input: {
    sourceId: string
    sourceRecordId?: string | null
    fallbackIdentityHash?: string | null
    identityHash?: string
    contentHash?: string
    status?: 'ACTIVE' | 'STALE_CANDIDATE' | 'ARCHIVED'
  }
) {
  const property = await createTestProperty(prisma, adminId)
  const listing = await createTestSourceListing(
    prisma,
    {
      adminId,
      propertyId: property.id,
      sourceId: input.sourceId,
      sourceRecordId: input.sourceRecordId,
      fallbackIdentityHash: input.fallbackIdentityHash ?? undefined
    },
    {
      identityHash: input.identityHash ?? 'a'.repeat(64),
      contentHash: input.contentHash ?? 'b'.repeat(64),
      status: input.status ?? 'ACTIVE',
      ...(input.status === 'ARCHIVED'
        ? {
            archivedAt: new Date('2026-09-01T10:00:00Z'),
            archivedBy: { connect: { id: adminId } },
            archiveReason: 'Test archive'
          }
        : {})
    }
  )

  return { property, listing }
}

export async function seedScopedActiveListing(
  prisma: PrismaClient,
  adminId: string,
  input: {
    sourceId: string
    sourceRecordId: string
    city: string
    bankName: string
  }
) {
  const property = await createTestProperty(prisma, adminId, {
    city: input.city
  })
  const listing = await createTestSourceListing(prisma, {
    adminId,
    propertyId: property.id,
    sourceId: input.sourceId,
    sourceRecordId: input.sourceRecordId
  })
  await createTestAuction(
    prisma,
    {
      propertyId: property.id,
      sourceListingId: listing.id
    },
    { bankName: input.bankName }
  )

  return { property, listing }
}

export async function seedPublishableProperty(
  prisma: PrismaClient,
  adminId: string,
  input: {
    sourceId: string
    title?: string | null
    addressLine?: string
    city?: string
    locality?: string | null
    stateCode?: string
    propertyTypeCode?: string
    assetClass?: 'PROPERTY' | 'VEHICLE' | 'MACHINERY'
    latitude?: number
    longitude?: number
    furnishing?: string | null
    floor?: string | null
    totalFloors?: string | null
    rooms?: number | null
    amenities?: string[]
    waterAvailability?: string | null
    electricityStatus?: string | null
    reservePrice?: string
    auctionStartsAt?: Date
    propertyStatus?: 'DRAFT' | 'ACTIVE' | 'ARCHIVED'
    listingStatus?: 'ACTIVE' | 'STALE_CANDIDATE' | 'ARCHIVED'
    auctionStatus?: 'DRAFT' | 'SCHEDULED' | 'OPEN' | 'CLOSED' | 'CANCELLED'
  }
) {
  const property = await createTestProperty(prisma, adminId, {
    title: input.title === undefined ? 'Publishable property' : input.title,
    status: input.propertyStatus ?? 'DRAFT',
    ...(input.addressLine !== undefined
      ? { addressLine: input.addressLine }
      : {}),
    ...(input.city !== undefined ? { city: input.city } : {}),
    ...(input.locality !== undefined ? { locality: input.locality } : {}),
    ...(input.stateCode !== undefined ? { stateCode: input.stateCode } : {}),
    ...(input.propertyTypeCode !== undefined
      ? { propertyTypeCode: input.propertyTypeCode }
      : {}),
    ...(input.assetClass !== undefined ? { assetClass: input.assetClass } : {}),
    ...(input.latitude !== undefined ? { latitude: input.latitude } : {}),
    ...(input.longitude !== undefined ? { longitude: input.longitude } : {}),
    ...(input.furnishing !== undefined ? { furnishing: input.furnishing } : {}),
    ...(input.floor !== undefined ? { floor: input.floor } : {}),
    ...(input.totalFloors !== undefined
      ? { totalFloors: input.totalFloors }
      : {}),
    ...(input.rooms !== undefined ? { rooms: input.rooms } : {}),
    ...(input.amenities !== undefined ? { amenities: input.amenities } : {}),
    ...(input.waterAvailability !== undefined
      ? { waterAvailability: input.waterAvailability }
      : {}),
    ...(input.electricityStatus !== undefined
      ? { electricityStatus: input.electricityStatus }
      : {})
  })
  const listing = await createTestSourceListing(
    prisma,
    {
      adminId,
      propertyId: property.id,
      sourceId: input.sourceId
    },
    { status: input.listingStatus ?? 'ACTIVE' }
  )
  const auction = await createTestAuction(
    prisma,
    {
      propertyId: property.id,
      sourceListingId: listing.id
    },
    {
      status: input.auctionStatus ?? 'SCHEDULED',
      ...(input.reservePrice !== undefined
        ? { reservePrice: input.reservePrice }
        : {}),
      ...(input.auctionStartsAt !== undefined
        ? {
            auctionStartsAt: input.auctionStartsAt,
            auctionEndsAt: new Date(
              input.auctionStartsAt.getTime() + 24 * 60 * 60 * 1000
            )
          }
        : {})
    }
  )

  return { property, listing, auction }
}
