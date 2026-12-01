import type { Auction, Property, SourceListing } from '@prisma/client'
import type { DbClient } from '../../../infra/db'
import { findPropertyById } from '../../../dao/property.dao'
import { findSourceListingById } from '../../../dao/sourceListing.dao'
import { findLatestAuctionBySourceListingId } from '../../../dao/auction.dao'
import { propertyReference } from '../catalogue/catalogueVisibility'
import type {
  ExistingCatalogueOut,
  FieldDiffEntryOut
} from '../../../interfaces/candidate.interface'
import type {
  EffectiveAuction,
  EffectiveProperty,
  EffectiveRecord
} from '../../../schemas/effectiveRecord'
import { propertyFacingSchema } from '../../ingestion/contracts/v1/common'
import {
  diffCandidateAssetClass,
  diffCandidateAuction,
  diffCandidateProperty
} from '../../catalogue/candidateFieldDiff'

export type ReviewCaseCatalogueContext = {
  property: Property
  sourceListing: SourceListing | null
  auction: Auction | null
  existingCatalogue: ExistingCatalogueOut
  catalogueEffective: EffectiveRecord
}

type DecimalLike = { toString(): string } | string | null | undefined
type AreaUnit = NonNullable<EffectiveProperty['area']>['unit']

function facingCode(value: string | null): EffectiveProperty['facing'] {
  const parsed = propertyFacingSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

function decimalString(value: DecimalLike): string | null {
  if (value == null) {
    return null
  }
  return typeof value === 'string' ? value : value.toString()
}

function calendarDateString(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null
}

function timestampString(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null
}

function areaFromColumns(
  value: DecimalLike,
  unit: string | null | undefined
): NonNullable<EffectiveProperty['area']> | null {
  if (value == null || unit == null) {
    return null
  }
  return {
    value: decimalString(value)!,
    unit: unit as AreaUnit
  }
}

function moneyFromColumns(
  amount: DecimalLike,
  currency: string
): { amount: string; currency: string } | null {
  const value = decimalString(amount)
  if (value == null) {
    return null
  }
  return { amount: value, currency }
}

function effectivePropertyAddressFromCatalogue(
  property: Property
): EffectiveProperty['address'] {
  return {
    line1: property.addressLine,
    locality: property.locality,
    district: property.district,
    city: property.city,
    state: property.stateCode,
    postalCode: property.postalCode,
    country: property.countryCode
  }
}

function effectivePropertyAreasFromCatalogue(
  property: Property
): Pick<
  EffectiveProperty,
  'area' | 'builtUpArea' | 'carpetArea' | 'pricePerSqFeet'
> {
  return {
    area: areaFromColumns(property.areaValue, property.areaUnit),
    builtUpArea: areaFromColumns(
      property.builtUpAreaValue,
      property.builtUpAreaUnit
    ),
    carpetArea: areaFromColumns(
      property.carpetAreaValue,
      property.carpetAreaUnit
    ),
    pricePerSqFeet: decimalString(property.pricePerSqFeet)
  }
}

function effectivePropertyIdentityFromCatalogue(
  property: Property
): Pick<
  EffectiveProperty,
  | 'subType'
  | 'title'
  | 'description'
  | 'possessionStatus'
  | 'ownershipType'
  | 'ownershipOfProperty'
  | 'titleDeedType'
  | 'ownerName'
  | 'borrowerName'
  | 'borrowerAddress'
  | 'guarantorName'
  | 'guarantorAddress'
> {
  return {
    subType: property.subType,
    title: property.title,
    description: property.description,
    possessionStatus: property.possessionStatus,
    ownershipType: property.ownershipType,
    ownershipOfProperty: property.ownershipOfProperty,
    titleDeedType: property.titleDeedType,
    ownerName: property.ownerName,
    borrowerName: property.borrowerName,
    borrowerAddress: property.borrowerAddress,
    guarantorName: property.guarantorName,
    guarantorAddress: property.guarantorAddress
  }
}

function effectivePropertyAttributesFromCatalogue(
  property: Property
): Omit<
  EffectiveProperty,
  | 'propertyType'
  | 'address'
  | 'area'
  | 'builtUpArea'
  | 'carpetArea'
  | 'pricePerSqFeet'
  | 'subType'
  | 'title'
  | 'description'
  | 'possessionStatus'
  | 'ownershipType'
  | 'ownershipOfProperty'
  | 'titleDeedType'
  | 'ownerName'
  | 'borrowerName'
  | 'borrowerAddress'
  | 'guarantorName'
  | 'guarantorAddress'
> {
  return {
    latitude: decimalString(property.latitude),
    longitude: decimalString(property.longitude),
    nearestLandmark: property.nearestLandmark,
    isLoanAvailable: property.isLoanAvailable,
    isCorner: property.isCorner,
    facing: facingCode(property.facing),
    furnishing: property.furnishing,
    floor: property.floor,
    totalFloors: property.totalFloors,
    unitsOnFloor: property.unitsOnFloor,
    rooms: property.rooms,
    bathrooms: property.bathrooms,
    carParking: property.carParking,
    amenities: property.amenities,
    projectName: property.projectName,
    developerName: property.developerName,
    ageOfConstruction: property.ageOfConstruction,
    waterAvailability: property.waterAvailability,
    electricityStatus: property.electricityStatus,
    highlights: property.highlights,
    symbolicPossessionOn: calendarDateString(property.symbolicPossessionOn),
    physicalPossessionOn: calendarDateString(property.physicalPossessionOn)
  }
}

export function effectivePropertyFromCatalogue(
  property: Property
): EffectiveProperty {
  return {
    propertyType:
      property.propertyTypeCode as EffectiveProperty['propertyType'],
    address: effectivePropertyAddressFromCatalogue(property),
    ...effectivePropertyIdentityFromCatalogue(property),
    ...effectivePropertyAreasFromCatalogue(property),
    ...effectivePropertyAttributesFromCatalogue(property)
  }
}

export function effectiveAuctionFromCatalogue(
  auction: Auction
): EffectiveAuction {
  return {
    bankName: auction.bankName ?? '',
    bankBranch: auction.bankBranch,
    bankAddress: auction.bankAddress,
    branchIfsc: auction.branchIfsc,
    reservePrice: {
      amount: auction.reservePrice.toString(),
      currency: auction.currency
    },
    emdAmount: moneyFromColumns(auction.emdAmount, auction.currency),
    indicativeMarketValue: moneyFromColumns(
      auction.indicativeMarketValue,
      auction.currency
    ),
    emdStartsAt: timestampString(auction.emdStartsAt),
    emdDeadlineAt: timestampString(auction.emdDeadlineAt),
    auctionStartsAt: timestampString(auction.auctionStartsAt) ?? '',
    auctionEndsAt: timestampString(auction.auctionEndsAt),
    inspectionAt: timestampString(auction.inspectionAt),
    inspectionEndsAt: timestampString(auction.inspectionEndsAt),
    status: auction.status as EffectiveAuction['status'],
    legalAction: auction.legalAction,
    sourceAuctionId: auction.sourceAuctionId,
    generalOfficerName: auction.generalOfficerName,
    generalOfficerDesignation: auction.generalOfficerDesignation,
    incrementPrice: moneyFromColumns(auction.incrementPrice, auction.currency),
    incrementPriceDuringExtension: moneyFromColumns(
      auction.incrementPriceDuringExtension,
      auction.currency
    ),
    extensionTriggerWindowMinutes: auction.extensionTriggerWindowMinutes,
    extensionDurationMinutes: auction.extensionDurationMinutes,
    contactName: auction.contactName,
    contactPhone: auction.contactPhone
  }
}

export function catalogueEffectiveFromRecords(
  property: Property,
  auction: Auction | null
): EffectiveRecord {
  const effective: EffectiveRecord = {
    assetClass: property.assetClass,
    property: effectivePropertyFromCatalogue(property)
  }

  if (auction) {
    effective.auction = effectiveAuctionFromCatalogue(auction)
  }

  return effective
}

export function buildExistingCatalogueOut(input: {
  property: Property | null
  sourceListing: SourceListing | null
  auction: Auction | null
}): ExistingCatalogueOut {
  return {
    sourceListing: input.sourceListing
      ? {
          id: input.sourceListing.id,
          sourceRecordId: input.sourceListing.sourceRecordId,
          sourceUrl: input.sourceListing.sourceUrl,
          status: input.sourceListing.status,
          identityHash: input.sourceListing.identityHash,
          contentHash: input.sourceListing.contentHash,
          lastSeenAt: input.sourceListing.lastSeenAt.toISOString()
        }
      : null,
    property: input.property
      ? {
          id: input.property.id,
          publicId: input.property.publicId,
          reference: propertyReference(input.property),
          propertyTypeCode: input.property.propertyTypeCode,
          addressLine: input.property.addressLine,
          city: input.property.city,
          stateCode: input.property.stateCode,
          postalCode: input.property.postalCode,
          title: input.property.title,
          status: input.property.status
        }
      : null,
    auction: input.auction
      ? {
          id: input.auction.id,
          publicId: input.auction.publicId,
          reservePrice: input.auction.reservePrice.toString(),
          currency: input.auction.currency,
          emdAmount: input.auction.emdAmount?.toString() ?? null,
          auctionStartsAt: input.auction.auctionStartsAt?.toISOString() ?? null,
          auctionEndsAt: input.auction.auctionEndsAt?.toISOString() ?? null,
          bankName: input.auction.bankName,
          status: input.auction.status
        }
      : null
  }
}

export function buildCatalogueFieldDiff(
  mergedEffective: EffectiveRecord,
  catalogue: ReviewCaseCatalogueContext
): {
  assetClass: FieldDiffEntryOut[]
  property: FieldDiffEntryOut[]
  auction: FieldDiffEntryOut[]
} {
  return {
    assetClass: diffCandidateAssetClass(
      mergedEffective.assetClass,
      catalogue.property.assetClass
    ),
    property: diffCandidateProperty(
      mergedEffective.property ?? null,
      catalogue.property
    ),
    auction: diffCandidateAuction(
      mergedEffective.auction ?? null,
      catalogue.auction
    )
  }
}

export async function resolveReviewCaseCatalogueContext(
  db: DbClient,
  input: {
    canonicalPropertyId: string | null
    linkedPropertyId: string | null
    linkedSourceListingId: string | null
  }
): Promise<ReviewCaseCatalogueContext | null> {
  const propertyId = input.canonicalPropertyId ?? input.linkedPropertyId
  if (!propertyId) {
    return null
  }

  const property = await findPropertyById(db, propertyId)
  if (!property) {
    return null
  }

  const sourceListing = input.linkedSourceListingId
    ? await findSourceListingById(db, input.linkedSourceListingId)
    : null

  const auction = sourceListing
    ? await findLatestAuctionBySourceListingId(db, sourceListing.id)
    : null

  const existingCatalogue = buildExistingCatalogueOut({
    property,
    sourceListing,
    auction
  })

  return {
    property,
    sourceListing,
    auction,
    existingCatalogue,
    catalogueEffective: catalogueEffectiveFromRecords(property, auction)
  }
}
