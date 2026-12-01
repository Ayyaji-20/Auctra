import { findReviewCaseApprovalRecord } from '../../../dao/propertyPairPublication.dao'
import { publicationAuctionFor } from './publicationAuction'
import type { Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import { NotFoundError } from '../../../http/errors'
import {
  clampLimit,
  decodeCursor,
  pageFromRows
} from '../../../http/pagination'
import { orderByIds } from '../../../infra/search'
import { presignGetUrlOrNull } from '../../../infra/s3'
import {
  approvalProgress,
  auctionReference,
  isPublishingDeskVisible,
  approvedReviewCase,
  latestApprovedCase,
  propertyReference,
  publishingStatusFromProperty,
  websiteStateFromProperty,
  type WebsiteState
} from './catalogueVisibility'
import { formatReviewReference } from '../../../lib/reviewReference'
import { loadReviewCaseWithClient } from '../reviewCases/reviewCaseQuery.service'
import { assembleReviewCaseUnionState } from '../reviewCases/reviewCaseViewModel.service'
import {
  effectiveAuctionFromCatalogue,
  effectivePropertyFromCatalogue
} from '../reviewCases/reviewCaseCatalogue.service'
import {
  findCatalogueAuctionByPublicId,
  findCatalogueListPropertiesByIds,
  findCataloguePropertyByPublicId,
  type auctionCatalogueListInclude,
  type propertyCatalogueInclude,
  type propertyCatalogueListInclude
} from '../../../dao/catalogue.dao'
import {
  countWaitingPropertyUpdates,
  findWaitingPropertyUpdatePage
} from '../../../dao/reviewCase.dao'

type PropertyRow = Prisma.PropertyGetPayload<{
  include: typeof propertyCatalogueInclude
}>

type PropertyListRow = Prisma.PropertyGetPayload<{
  include: typeof propertyCatalogueListInclude
}>

type AuctionListRow = Prisma.AuctionGetPayload<{
  include: typeof auctionCatalogueListInclude
}>

type ListReviewCase = PropertyListRow['reviewCases'][number]

export type PublishingDesk =
  'all' | 'published' | 'ready' | 'unpublished' | 'archived'

export type CataloguePropertyListFilters = {
  q?: string
  city?: string
  propertyType?: string
  bankName?: string
  websiteState?: WebsiteState
  desk?: PublishingDesk
  sort?: 'updatedAt' | 'nextAuctionAt'
  includeFacets?: boolean
}

export type CatalogueAuctionListFilters = {
  q?: string
  auctionDateFrom?: string
  auctionDateTo?: string
  bankName?: string
  city?: string
  platform?: string
  status?: string
  /** When true: property websiteState PUBLISHED and auction SCHEDULED or OPEN. */
  published?: boolean
  desk?: PublishingDesk
  sort?: 'auctionStartsAt' | 'updatedAt'
  includeFacets?: boolean
}

function decimalString(value: { toString(): string } | null | undefined) {
  return value == null ? null : value.toString()
}

function slug(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

function latestReviewSteps<T extends ListReviewCase>(property: {
  reviewCases: T[]
}): T['approvalSteps'] {
  return approvedReviewCase(property.reviewCases)?.approvalSteps ?? []
}

function propertyIsOnPublishingDesk(property: PropertyRow) {
  return isPublishingDeskVisible(property.status)
}

function nextAuctionAt(property: PropertyListRow) {
  const upcoming = property.auctions
    .map((auction) => auction.auctionStartsAt)
    .filter((value): value is Date => value != null)
    .sort((left, right) => left.getTime() - right.getTime())
  return upcoming[0] ?? null
}

function primaryBank(property: PropertyListRow) {
  return property.auctions.find((auction) => auction.bankName)?.bankName ?? null
}

function primaryListing(property: PropertyRow) {
  return property.listings[0] ?? null
}

function publicUrlFor(property: PropertyRow) {
  if (websiteStateFromProperty(property) !== 'PUBLISHED') {
    return null
  }
  const city = slug(property.city || 'india')
  const locality = slug(property.locality || property.city || 'listing')
  const reference = propertyReference(property).toLowerCase()
  return `/auctions/${city}/${locality}/${reference}`
}

function awaitingPublishCase<T extends ListReviewCase>(property: {
  reviewCases: T[]
}): T | null {
  return (
    property.reviewCases.find(
      (reviewCase) =>
        reviewCase.status === 'OPEN' && reviewCase.awaitingPublishAt !== null
    ) ?? null
  )
}

/** Before/now values of an approved update waiting for a publisher. */
async function pendingUpdateFor(
  fastify: FastifyInstance,
  property: PropertyRow
) {
  const waiting = awaitingPublishCase(property)
  if (!waiting) {
    return null
  }
  const reviewCase = await loadReviewCaseWithClient(fastify.prisma, waiting.id)
  const { union } = await assembleReviewCaseUnionState(
    fastify.prisma,
    reviewCase
  )
  return {
    reviewCaseId: waiting.id,
    reviewCaseVersion: waiting.version,
    reviewReference: formatReviewReference(waiting.referenceNumber),
    approvedAt: waiting.awaitingPublishAt!.toISOString(),
    fields: union.fields.map((field) => ({
      path: field.path,
      value: field.value ?? null,
      catalogueValue: field.catalogueValue ?? null
    }))
  }
}

function publicationReviewCaseFor(property: PropertyRow) {
  const reviewCase =
    awaitingPublishCase(property) ?? latestApprovedCase(property.reviewCases)
  return reviewCase ? { id: reviewCase.id, version: reviewCase.version } : null
}

function toPropertyListItem(property: PropertyListRow) {
  const steps = latestReviewSteps(property)
  return {
    propertyId: property.id,
    publicId: property.publicId,
    reference: propertyReference(property),
    title: property.title ?? property.addressLine,
    addressLine: property.addressLine,
    city: property.city,
    state: property.stateCode,
    propertyType: property.propertyTypeCode,
    bankName: primaryBank(property),
    linkedAuctionCount: property.auctions.length,
    nextAuctionStartsAt: nextAuctionAt(property)?.toISOString() ?? null,
    websiteState: websiteStateFromProperty(property),
    publishingStatus: publishingStatusFromProperty(property),
    updateReady: awaitingPublishCase(property) !== null,
    overallApproval: approvalProgress(steps),
    updatedAt: property.updatedAt.toISOString(),
    version: property.version
  }
}

// Serializes linked auction summary for property detail
function toLinkedAuction(
  auction: PropertyRow['auctions'][number],
  property: PropertyRow
) {
  return {
    auctionId: auction.id,
    publicId: auction.publicId,
    reference: auctionReference(auction),
    startsAt: auction.auctionStartsAt?.toISOString() ?? null,
    reserveAmount: decimalString(auction.reservePrice),
    emdAmount: decimalString(auction.emdAmount),
    indicativeMarketValue: decimalString(auction.indicativeMarketValue),
    currency: auction.currency,
    platform: primaryListing(property)?.source.code ?? null,
    status: auction.status,
    overallApproval: approvalProgress(latestReviewSteps(property)),
    details: effectiveAuctionFromCatalogue(auction)
  }
}

async function toAssetPreview(document: PropertyRow['documents'][number]) {
  const url = await presignGetUrlOrNull({
    bucket: document.storageBucket,
    key: document.storageKey
  })
  const isPhoto = document.documentType.toUpperCase() === 'PHOTO'
  return {
    sourceReferences: document.sourceReferences ?? null,
    fileName: document.originalFilename,
    label: document.documentType,
    mimeType: document.mimeType,
    byteSize: document.byteSize.toString(),
    url,
    kind: isPhoto ? ('image' as const) : ('document' as const)
  }
}

/** Approved updates waiting for a publisher, independent of the published-catalogue page. */
export async function listWaitingPropertyUpdates(
  fastify: FastifyInstance,
  pagination: { cursor?: string; limit?: number }
) {
  const limit = clampLimit(pagination.limit)
  const cursor = pagination.cursor ? decodeCursor(pagination.cursor) : undefined
  const rows = await findWaitingPropertyUpdatePage(fastify.prisma, {
    take: limit + 1,
    cursor
  })
  const { page, nextCursor } = pageFromRows(rows, limit, (row) => ({
    sortValue: row.awaitingPublishAt!.toISOString(),
    id: row.id
  }))
  const propertyIds: string[] = []
  for (const row of page) {
    if (
      row.canonicalPropertyId &&
      !propertyIds.includes(row.canonicalPropertyId)
    ) {
      propertyIds.push(row.canonicalPropertyId)
    }
  }
  const properties = await findCatalogueListPropertiesByIds(
    fastify.prisma,
    propertyIds
  )
  const total = await countWaitingPropertyUpdates(fastify.prisma)
  return {
    data: orderByIds(propertyIds, properties).map(toPropertyListItem),
    total,
    limit,
    nextCursor
  }
}

export async function getCatalogueProperty(
  fastify: FastifyInstance,
  publicId: string
) {
  const property = await findCataloguePropertyByPublicId(
    fastify.prisma,
    publicId
  )
  if (!property || !propertyIsOnPublishingDesk(property)) {
    throw new NotFoundError(
      'Property not found',
      'CATALOGUE_PROPERTY_NOT_FOUND'
    )
  }

  const listing = primaryListing(property)
  const assets = await Promise.all(property.documents.map(toAssetPreview))
  const images = assets.filter((asset) => asset.kind === 'image')
  const documents = assets.filter((asset) => asset.kind === 'document')

  const publicationReviewCase = publicationReviewCaseFor(property)
  const publicationCase = property.reviewCases.find(
    (item) => item.id === publicationReviewCase?.id
  )
  const approval = publicationCase
    ? await findReviewCaseApprovalRecord(fastify.prisma, publicationCase.id)
    : null
  const publicationAuction = publicationCase
    ? publicationAuctionFor(
        publicationCase,
        property.auctions,
        approval?.approvalRecord
      )
    : null

  return {
    ...toPropertyListItem(property),
    occupancy: property.possessionStatus,
    ownershipOfProperty: property.ownershipOfProperty,
    pricePerSqFeet: decimalString(property.pricePerSqFeet),
    ownerName: property.ownerName,
    borrowerName: property.borrowerName,
    borrowerAddress: property.borrowerAddress,
    guarantorName: property.guarantorName,
    guarantorAddress: property.guarantorAddress,
    area: property.areaValue
      ? {
          value: decimalString(property.areaValue),
          unit: property.areaUnit
        }
      : null,
    coordinates:
      property.latitude != null && property.longitude != null
        ? {
            latitude: decimalString(property.latitude),
            longitude: decimalString(property.longitude)
          }
        : null,
    source: {
      sourceCode: listing?.source.code ?? null,
      sourceId: listing?.sourceRecordId ?? listing?.sourcePropertyId ?? null,
      sourceUrl: listing?.sourceUrl ?? null,
      sourcePropertyId: listing?.sourcePropertyId ?? null,
      observedAt: listing?.lastSeenAt.toISOString() ?? null
    },
    images,
    documents,
    publicUrl: publicUrlFor(property),
    details: effectivePropertyFromCatalogue(property),
    linkedAuctions: property.auctions.map((auction) =>
      toLinkedAuction(auction, property)
    ),
    pendingUpdate: await pendingUpdateFor(fastify, property),
    publicationReviewCase,
    publicationAuction,
    approvalSteps: latestReviewSteps(property).map((step) => ({
      name: step.group.name,
      status: step.status,
      decidedAt: step.decidedAt?.toISOString() ?? null,
      decidedByName: step.decidedBy?.displayName ?? null
    }))
  }
}

function toAuctionListItem(auction: AuctionListRow) {
  const property = auction.property
  const platform = auction.sourceListing.source.code
  return {
    auctionId: auction.id,
    publicId: auction.publicId,
    reference: auctionReference(auction),
    propertyId: property.id,
    propertyPublicId: property.publicId,
    propertyReference: propertyReference(property),
    propertyTitle: property.title ?? property.addressLine,
    city: property.city,
    bankName: auction.bankName,
    startsAt: auction.auctionStartsAt?.toISOString() ?? null,
    updatedAt: auction.updatedAt.toISOString(),
    reserveAmount: decimalString(auction.reservePrice),
    currency: auction.currency,
    status: auction.status,
    overallApproval: approvalProgress(latestReviewSteps(property)),
    platform
  }
}

export async function getCatalogueAuction(
  fastify: FastifyInstance,
  publicId: string
) {
  const auction = await findCatalogueAuctionByPublicId(fastify.prisma, publicId)
  if (!auction || !propertyIsOnPublishingDesk(auction.property)) {
    throw new NotFoundError('Auction not found', 'CATALOGUE_AUCTION_NOT_FOUND')
  }

  const property = auction.property
  const listing = auction.sourceListing
  const latestCase = approvedReviewCase(property.reviewCases)

  return {
    ...toAuctionListItem(auction),
    publicationReviewCase: publicationReviewCaseFor(property),
    bankBranch: auction.bankBranch,
    bankAddress: auction.bankAddress,
    branchIfsc: auction.branchIfsc,
    legalAction: auction.legalAction,
    sourceAuctionId: auction.sourceAuctionId,
    indicativeMarketValue: decimalString(auction.indicativeMarketValue),
    platformUrl: listing.sourceUrl,
    endsAt: auction.auctionEndsAt?.toISOString() ?? null,
    emdAmount: decimalString(auction.emdAmount),
    emdStartsAt: auction.emdStartsAt?.toISOString() ?? null,
    emdDeadlineAt: auction.emdDeadlineAt?.toISOString() ?? null,
    inspectionAt: auction.inspectionAt?.toISOString() ?? null,
    inspectionEndsAt: auction.inspectionEndsAt?.toISOString() ?? null,
    possessionStatus: property.possessionStatus,
    generalOfficerName: auction.generalOfficerName,
    generalOfficerDesignation: auction.generalOfficerDesignation,
    incrementPrice: decimalString(auction.incrementPrice),
    incrementPriceDuringExtension: decimalString(
      auction.incrementPriceDuringExtension
    ),
    extensionTriggerWindowMinutes: auction.extensionTriggerWindowMinutes,
    extensionDurationMinutes: auction.extensionDurationMinutes,
    authorisedOfficer: auction.contactName,
    officerPhone: auction.contactPhone,
    risks: property.highlights,
    dueDiligenceSummary: null,
    source: {
      sourceCode: listing.source.code,
      sourceId: listing.sourceRecordId ?? listing.sourcePropertyId,
      sourceUrl: listing.sourceUrl,
      sourcePropertyId: listing.sourcePropertyId,
      observedAt: listing.lastSeenAt.toISOString()
    },
    submittedAt: latestCase?.openedAt.toISOString() ?? null,
    propertySummary: {
      title: property.title ?? property.addressLine,
      addressLine: `${propertyReference(property)} · ${property.addressLine}`,
      websiteState: websiteStateFromProperty(property),
      publicUrl: publicUrlFor(property)
    },
    siblingAuctions: property.auctions
      .filter((row) => row.id !== auction.id)
      .map((row) => ({
        auctionId: row.id,
        publicId: row.publicId,
        reference: auctionReference(row),
        startsAt: row.auctionStartsAt?.toISOString() ?? null,
        status: row.status
      })),
    approvalSteps: (latestCase?.approvalSteps ?? []).map((step) => ({
      name: step.group.name,
      status: step.status,
      decidedAt: step.decidedAt?.toISOString() ?? null,
      decidedByName: step.decidedBy?.displayName ?? null
    }))
  }
}
