import type { Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import type {
  PublicPropertyAssetOut,
  PublicPropertyAuctionStatus,
  PublicPropertyDetailOut,
  PublicPropertyListItemOut
} from '../../interfaces/publicProperty.interface'
import { NotFoundError } from '../../http/errors'
import { presignGetUrlOrNull } from '../../infra/s3'
import {
  findActivePublicPropertyByPublicId,
  publicPropertyInclude,
  type PublicPropertyListRow
} from '../../dao/property.dao'
import { selectCurrentAuction } from '../catalogue/auctionVisibility'
import { selectPrimaryPublicPhoto } from './primaryPublicPhoto'

type PublicPropertyRecord = Prisma.PropertyGetPayload<{
  include: typeof publicPropertyInclude
}>

type AssetRecord = Pick<
  PublicPropertyRecord['documents'][number],
  | 'publicId'
  | 'documentType'
  | 'originalFilename'
  | 'mimeType'
  | 'byteSize'
  | 'storageBucket'
  | 'storageKey'
>

export function decimalString(
  value: { toString(): string } | null | undefined
): string | null {
  return value == null ? null : value.toString()
}

function calendarDateString(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null
}

export function areaOut(
  value: { toString(): string } | null | undefined,
  unit: string | null | undefined
): { value: string; unit: string } | null {
  if (value == null || unit == null) {
    return null
  }
  return { value: value.toString(), unit }
}

function deriveAuctionStatus(
  startsAt: Date | null | undefined,
  endsAt: Date | null | undefined,
  now: Date
): PublicPropertyAuctionStatus {
  if (startsAt && startsAt > now) {
    return 'UPCOMING'
  }
  if (startsAt && endsAt && now >= startsAt && now <= endsAt) {
    return 'LIVE'
  }
  return 'CLOSED'
}

export async function toAsset(
  document: AssetRecord
): Promise<PublicPropertyAssetOut> {
  const url = await presignGetUrlOrNull({
    bucket: document.storageBucket,
    key: document.storageKey
  })
  return {
    publicId: document.publicId,
    type: document.documentType,
    filename: document.originalFilename,
    mimeType: document.mimeType,
    byteSize: document.byteSize.toString(),
    url
  }
}

export async function toListItem(
  property: PublicPropertyListRow
): Promise<PublicPropertyListItemOut | null> {
  const auction = selectCurrentAuction(property.auctions)
  if (!auction) {
    return null
  }
  const photo = selectPrimaryPublicPhoto(property.documents)
  const now = new Date()

  return {
    publicId: property.publicId,
    title: property.title ?? '',
    address: {
      locality: property.locality,
      city: property.city,
      stateCode: property.stateCode
    },
    propertyType: property.propertyTypeCode,
    reservePrice: auction.reservePrice.toString(),
    currency: auction.currency,
    thumbnailUrl: photo
      ? await presignGetUrlOrNull({
          bucket: photo.storageBucket,
          key: photo.storageKey
        })
      : null,
    area: areaOut(property.areaValue, property.areaUnit),
    emdAmount: decimalString(auction.emdAmount),
    possessionStatus: property.possessionStatus,
    bankName: auction.bankName ?? null,
    auction: {
      publicId: auction.publicId,
      startsAt: auction.auctionStartsAt?.toISOString() ?? null,
      endsAt: auction.auctionEndsAt?.toISOString() ?? null,
      status: deriveAuctionStatus(
        auction.auctionStartsAt,
        auction.auctionEndsAt,
        now
      )
    }
  }
}

async function toDetailOut(
  property: PublicPropertyRecord,
  listItem: PublicPropertyListItemOut,
  auction: PublicPropertyRecord['auctions'][number]
): Promise<PublicPropertyDetailOut> {
  const assets = await Promise.all(property.documents.map(toAsset))
  const now = new Date()
  const {
    reservePrice: _rp,
    emdAmount: _emd,
    currency: _curr,
    bankName: _bn,
    auction: _cardAuction,
    ...restListItem
  } = listItem

  return {
    ...restListItem,
    description: property.description,
    assetClass: property.assetClass,
    subType: property.subType,
    ownershipType: property.ownershipType,
    titleDeedType: property.titleDeedType,
    location: {
      district: property.district,
      nearestLandmark: property.nearestLandmark,
      surveyNumber: property.surveyNumber,
      unitNumber: property.unitNumber,
      latitude: decimalString(property.latitude),
      longitude: decimalString(property.longitude)
    },
    area: areaOut(property.areaValue, property.areaUnit),
    specs: {
      builtUpArea: areaOut(property.builtUpAreaValue, property.builtUpAreaUnit),
      carpetArea: areaOut(property.carpetAreaValue, property.carpetAreaUnit),
      isLoanAvailable: property.isLoanAvailable,
      isCorner: property.isCorner,
      facing: property.facing,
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
      electricityStatus: property.electricityStatus
    },
    highlights: property.highlights,
    possessionStatus: property.possessionStatus,
    symbolicPossessionOn: calendarDateString(property.symbolicPossessionOn),
    physicalPossessionOn: calendarDateString(property.physicalPossessionOn),
    auction: {
      publicId: auction.publicId,
      reservePrice: auction.reservePrice.toString(),
      emdAmount: decimalString(auction.emdAmount),
      currency: auction.currency,
      startsAt: auction.auctionStartsAt?.toISOString() ?? null,
      endsAt: auction.auctionEndsAt?.toISOString() ?? null,
      emdStartsAt: auction.emdStartsAt?.toISOString() ?? null,
      emdDeadlineAt: auction.emdDeadlineAt?.toISOString() ?? null,
      inspectionAt: auction.inspectionAt?.toISOString() ?? null,
      inspectionEndsAt: auction.inspectionEndsAt?.toISOString() ?? null,
      noticeDate: calendarDateString(auction.noticeDate),
      bankName: auction.bankName,
      generalOfficerName: auction.generalOfficerName,
      generalOfficerDesignation: auction.generalOfficerDesignation,
      incrementPrice: decimalString(auction.incrementPrice),
      incrementPriceDuringExtension: decimalString(
        auction.incrementPriceDuringExtension
      ),
      extensionTriggerWindowMinutes: auction.extensionTriggerWindowMinutes,
      extensionDurationMinutes: auction.extensionDurationMinutes,
      bankBranch: auction.bankBranch,
      bankAddress: auction.bankAddress,
      branchIfsc: auction.branchIfsc,
      legalAction: auction.legalAction,
      status: deriveAuctionStatus(
        auction.auctionStartsAt,
        auction.auctionEndsAt,
        now
      )
    },
    photos: assets.filter((asset) => asset.type.toUpperCase() === 'PHOTO'),
    documents: assets.filter((asset) => asset.type.toUpperCase() !== 'PHOTO')
  }
}

export async function getPublicProperty(
  fastify: FastifyInstance,
  publicId: string
): Promise<PublicPropertyDetailOut> {
  const property = await findActivePublicPropertyByPublicId(
    fastify.prisma,
    publicId
  )
  if (!property) {
    throw new NotFoundError('Property not found', 'PROPERTY_NOT_FOUND')
  }
  const auction = selectCurrentAuction(property.auctions)
  const listItem = await toListItem(property)
  if (!auction || !listItem) {
    throw new NotFoundError('Property not found', 'PROPERTY_NOT_FOUND')
  }
  return toDetailOut(property, listItem, auction)
}
