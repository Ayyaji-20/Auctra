import type {
  AssetClass,
  AuctionStatus,
  Prisma,
  PropertyAreaUnit
} from '@prisma/client'
import type { DbClient } from '../../infra/db'
import {
  createAuction,
  findLatestAuctionBySourceListingId,
  updateAuctionById
} from '../../dao/auction.dao'
import type { IngestionRecord } from '../ingestion/contracts/v1/record'
import { computePropertyFingerprint } from './propertyFingerprint.service'
import { ingestionRecordIdentityParts } from './sourceListingIdentity.service'
import { resolveAssetClass } from '../ingestion/contracts/v1/common'

type IngestionArea = NonNullable<IngestionRecord['property']['area']>

type PropertyRecordFields = {
  propertyTypeCode: string
  assetClass: AssetClass
  addressLine: string
  locality: string | null
  city: string
  district: string | null
  stateCode: string
  postalCode: string | null
  countryCode: string
  propertyFingerprint: string | null
  areaValue: string | null
  areaUnit: PropertyAreaUnit | null
  possessionStatus: string | null
  title: string | null
  description: string | null
  subType: string | null
  ownershipType: string | null
  ownershipOfProperty: string | null
  titleDeedType: string | null
  ownerName: string | null
  borrowerName: string | null
  borrowerAddress: string | null
  guarantorName: string | null
  guarantorAddress: string | null
  builtUpAreaValue: string | null
  builtUpAreaUnit: PropertyAreaUnit | null
  carpetAreaValue: string | null
  carpetAreaUnit: PropertyAreaUnit | null
  pricePerSqFeet: string | null
  latitude: string | null
  longitude: string | null
  nearestLandmark: string | null
  isLoanAvailable: boolean | null
  isCorner: boolean | null
  facing: string | null
  furnishing: string | null
  floor: string | null
  totalFloors: string | null
  unitsOnFloor: number | null
  rooms: number | null
  bathrooms: number | null
  carParking: number | null
  amenities: string[]
  projectName: string | null
  developerName: string | null
  ageOfConstruction: string | null
  waterAvailability: string | null
  electricityStatus: string | null
  highlights: string | null
  symbolicPossessionOn: Date | null
  physicalPossessionOn: Date | null
}

type AuctionRecordFields = {
  sourceAuctionId: string | null
  reservePrice: string
  currency: string
  emdAmount: string | null
  indicativeMarketValue: string | null
  auctionStartsAt: Date | null
  auctionEndsAt: Date | null
  emdStartsAt: Date | null
  emdDeadlineAt: Date | null
  inspectionAt: Date | null
  inspectionEndsAt: Date | null
  bankName: string | null
  bankBranch: string | null
  bankAddress: string | null
  branchIfsc: string | null
  legalAction: string | null
  generalOfficerName: string | null
  generalOfficerDesignation: string | null
  incrementPrice: string | null
  incrementPriceDuringExtension: string | null
  extensionTriggerWindowMinutes: number | null
  extensionDurationMinutes: number | null
  contactName: string | null
  contactPhone: string | null
  status: AuctionStatus
}

export function listingIdentityFromRecord(record: IngestionRecord): {
  sourceRecordId: string | null
  fallbackIdentityHash: string | null
} {
  return ingestionRecordIdentityParts(record)
}

function areaUnitOrNull(
  area: IngestionArea | null | undefined
): PropertyAreaUnit | null {
  return area?.unit ?? null
}

function areaValueOrNull(
  area: IngestionArea | null | undefined
): string | null {
  return area?.value ?? null
}

function boundedDecimalString(
  value: string | null | undefined,
  min: number,
  max: number
): string | null {
  if (value == null || value.trim() === '') {
    return null
  }
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric < min || numeric > max) {
    return null
  }
  return value.trim()
}

function calendarDateOrNull(value: string | null | undefined): Date | null {
  return value ? new Date(`${value}T00:00:00.000Z`) : null
}

function timestampOrNull(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null
}

function textOrNull(value: string | number | null | undefined): string | null {
  if (value == null) {
    return null
  }
  return String(value)
}

function decimalOrNull(
  value: number | string | { amount: string } | null | undefined
): string | null {
  if (value == null) {
    return null
  }
  if (typeof value === 'object' && 'amount' in value) {
    const numeric = Number(value.amount)
    return Number.isFinite(numeric) ? String(value.amount) : null
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const numeric = Number(value)
    return Number.isFinite(numeric) ? value.trim() : null
  }
  return null
}

function propertyAddressFieldsFromRecord(
  address: IngestionRecord['property']['address']
): Pick<
  PropertyRecordFields,
  | 'addressLine'
  | 'locality'
  | 'city'
  | 'district'
  | 'stateCode'
  | 'postalCode'
  | 'countryCode'
> {
  return {
    addressLine: address?.line1 ?? '',
    locality: address?.locality ?? null,
    city: address?.city ?? '',
    district: address?.district ?? null,
    stateCode: address?.state ?? '',
    postalCode: address?.postalCode ?? null,
    countryCode: address?.country ?? 'IN'
  }
}

function propertyDetailFieldsFromRecord(
  property: IngestionRecord['property']
): Omit<
  PropertyRecordFields,
  | 'propertyTypeCode'
  | 'assetClass'
  | 'addressLine'
  | 'locality'
  | 'city'
  | 'district'
  | 'stateCode'
  | 'postalCode'
  | 'countryCode'
  | 'propertyFingerprint'
> {
  return {
    areaValue: areaValueOrNull(property.area),
    areaUnit: areaUnitOrNull(property.area),
    possessionStatus: property.possessionStatus ?? null,
    title: property.title ?? null,
    description: property.description ?? null,
    subType: property.subType ?? null,
    ownershipType: property.ownershipType ?? null,
    ownershipOfProperty: property.ownershipOfProperty ?? null,
    titleDeedType: property.titleDeedType ?? null,
    ownerName: property.ownerName ?? null,
    borrowerName: property.borrowerName ?? null,
    borrowerAddress: property.borrowerAddress ?? null,
    guarantorName: property.guarantorName ?? null,
    guarantorAddress: property.guarantorAddress ?? null,
    builtUpAreaValue: areaValueOrNull(property.builtUpArea),
    builtUpAreaUnit: areaUnitOrNull(property.builtUpArea),
    carpetAreaValue: areaValueOrNull(property.carpetArea),
    carpetAreaUnit: areaUnitOrNull(property.carpetArea),
    pricePerSqFeet: decimalOrNull(property.pricePerSqFeet),
    latitude: boundedDecimalString(property.latitude, -90, 90),
    longitude: boundedDecimalString(property.longitude, -180, 180),
    nearestLandmark: property.nearestLandmark ?? null,
    isLoanAvailable: property.isLoanAvailable ?? null,
    isCorner: property.isCorner ?? null,
    facing: property.facing ?? null,
    furnishing: property.furnishing ?? null,
    floor: property.floor ?? null,
    totalFloors: property.totalFloors ?? null,
    unitsOnFloor: property.unitsOnFloor ?? null,
    rooms: property.rooms ?? null,
    bathrooms: property.bathrooms ?? null,
    carParking: property.carParking ?? null,
    amenities: property.amenities ?? [],
    projectName: property.projectName ?? null,
    developerName: property.developerName ?? null,
    ageOfConstruction: textOrNull(property.ageOfConstruction),
    waterAvailability: property.waterAvailability ?? null,
    electricityStatus: property.electricityStatus ?? null,
    highlights: property.highlights ?? null,
    symbolicPossessionOn: calendarDateOrNull(property.symbolicPossessionOn),
    physicalPossessionOn: calendarDateOrNull(property.physicalPossessionOn)
  }
}

export function propertyFieldsFromRecord(
  record: IngestionRecord
): PropertyRecordFields {
  const city = record.property.address?.city?.trim()
  return {
    propertyTypeCode: record.property.propertyType ?? '',
    assetClass: resolveAssetClass(record.assetClass),
    ...propertyAddressFieldsFromRecord(record.property.address),
    ...propertyDetailFieldsFromRecord(record.property),
    propertyFingerprint: city
      ? computePropertyFingerprint({
          propertyType: record.property.propertyType,
          address: {
            line1: record.property.address?.line1,
            city: record.property.address?.city,
            state: record.property.address?.state,
            postalCode: record.property.address?.postalCode,
            country: record.property.address?.country
          }
        })
      : null
  }
}

export function auctionFieldsFromRecord(
  record: IngestionRecord
): AuctionRecordFields {
  const auction = record.auction

  return {
    sourceAuctionId: auction.sourceAuctionId ?? null,
    reservePrice: auction.reservePrice?.amount ?? '',
    currency: auction.reservePrice?.currency ?? 'INR',
    emdAmount: auction.emdAmount?.amount ?? null,
    indicativeMarketValue: decimalOrNull(auction.indicativeMarketValue),
    auctionStartsAt: timestampOrNull(auction.auctionStartsAt),
    auctionEndsAt: timestampOrNull(auction.auctionEndsAt),
    emdStartsAt: timestampOrNull(auction.emdStartsAt),
    emdDeadlineAt: timestampOrNull(auction.emdDeadlineAt),
    inspectionAt: timestampOrNull(auction.inspectionAt),
    inspectionEndsAt: timestampOrNull(auction.inspectionEndsAt),
    bankName: auction.bankName ?? null,
    bankBranch: auction.bankBranch ?? null,
    bankAddress: auction.bankAddress ?? null,
    branchIfsc: auction.branchIfsc ?? null,
    legalAction: auction.legalAction ?? null,
    generalOfficerName: auction.generalOfficerName ?? null,
    generalOfficerDesignation: auction.generalOfficerDesignation ?? null,
    incrementPrice: auction.incrementPrice?.amount ?? null,
    incrementPriceDuringExtension:
      auction.incrementPriceDuringExtension?.amount ?? null,
    extensionTriggerWindowMinutes:
      auction.extensionTriggerWindowMinutes ?? null,
    extensionDurationMinutes: auction.extensionDurationMinutes ?? null,
    contactName: auction.contactName ?? null,
    contactPhone: auction.contactPhone ?? null,
    status: mapIngestionAuctionStatusToPrisma(auction.status)
  }
}

export function propertyCreateDataFromRecord(
  record: IngestionRecord,
  actorUserId: string
): Prisma.PropertyCreateInput {
  return {
    ...propertyFieldsFromRecord(record),
    createdBy: { connect: { id: actorUserId } },
    updatedBy: { connect: { id: actorUserId } }
  }
}

export function propertyUpdateDataFromRecord(
  record: IngestionRecord,
  actorUserId: string
): Prisma.PropertyUpdateInput {
  return {
    ...propertyFieldsFromRecord(record),
    isLoanAvailable: record.property.isLoanAvailable,
    updatedBy: { connect: { id: actorUserId } },
    version: { increment: 1 }
  }
}

export function listingCreateDataFromRecord(
  record: IngestionRecord,
  propertyId: string,
  sourceId: string,
  actorUserId: string
): Prisma.SourceListingCreateInput {
  const identity = listingIdentityFromRecord(record)
  const observedAt = new Date(record.observedAt)

  return {
    source: { connect: { id: sourceId } },
    property: { connect: { id: propertyId } },
    sourceRecordId: identity.sourceRecordId,
    sourcePropertyId: record.sourcePropertyId ?? null,
    fallbackIdentityHash: identity.fallbackIdentityHash,
    sourceUrl: record.sourceUrl,
    identityHash: record.hashes.listingHash,
    contentHash: record.hashes.auctionHash,
    firstSeenAt: observedAt,
    lastSeenAt: observedAt,
    createdBy: { connect: { id: actorUserId } },
    updatedBy: { connect: { id: actorUserId } }
  }
}

export function listingUpdateDataFromRecord(
  record: IngestionRecord,
  actorUserId: string
): Prisma.SourceListingUpdateInput {
  const observedAt = new Date(record.observedAt)

  return {
    sourceUrl: record.sourceUrl,
    sourcePropertyId: record.sourcePropertyId ?? null,
    identityHash: record.hashes.listingHash,
    contentHash: record.hashes.auctionHash,
    lastSeenAt: observedAt,
    updatedBy: { connect: { id: actorUserId } },
    version: { increment: 1 }
  }
}

export function mapIngestionAuctionStatusToPrisma(
  status: IngestionRecord['auction']['status']
): AuctionStatus {
  return status ?? 'DRAFT'
}

export function auctionCreateDataFromRecord(
  record: IngestionRecord,
  propertyId: string,
  sourceListingId: string
): Prisma.AuctionCreateInput {
  return {
    ...auctionFieldsFromRecord(record),
    property: { connect: { id: propertyId } },
    sourceListing: { connect: { id: sourceListingId } }
  }
}

export function auctionUpdateDataFromRecord(
  record: IngestionRecord
): Prisma.AuctionUpdateInput {
  return {
    ...auctionFieldsFromRecord(record),
    generalOfficerName: record.auction.generalOfficerName,
    generalOfficerDesignation: record.auction.generalOfficerDesignation,
    incrementPrice:
      record.auction.incrementPrice === undefined
        ? undefined
        : (record.auction.incrementPrice?.amount ?? null),
    incrementPriceDuringExtension:
      record.auction.incrementPriceDuringExtension === undefined
        ? undefined
        : (record.auction.incrementPriceDuringExtension?.amount ?? null),
    extensionTriggerWindowMinutes: record.auction.extensionTriggerWindowMinutes,
    extensionDurationMinutes: record.auction.extensionDurationMinutes,
    version: { increment: 1 }
  }
}

export async function findOrCreateAuctionForListing(
  db: DbClient,
  record: IngestionRecord,
  propertyId: string,
  sourceListingId: string
): Promise<{ id: string }> {
  const existing = await findLatestAuctionBySourceListingId(db, sourceListingId)

  if (existing) {
    return updateAuctionById(
      db,
      existing.id,
      auctionUpdateDataFromRecord(record)
    )
  }

  return createAuction(
    db,
    auctionCreateDataFromRecord(record, propertyId, sourceListingId)
  )
}
