import type {
  AuctionStatus,
  DocumentReviewStatus,
  PropertyStatus,
  SourceListingStatus
} from '@prisma/client'
import { UnprocessableEntityError } from '../../../http/errors'
import type { ErrorDetail } from '../../../http/envelope'
import { selectCurrentAuction } from '../../catalogue/auctionVisibility'

export type PublishabilityAuction = {
  status: AuctionStatus
  reservePrice: { toString(): string } | string | number
  auctionStartsAt: Date | null
  auctionEndsAt: Date | null
  currency?: string
}

export type PublishabilityInput = {
  property: {
    status: PropertyStatus
    addressLine: string
    city: string
    stateCode: string
    propertyTypeCode: string
    title: string | null
  }
  listings: Array<{ status: SourceListingStatus }>
  auctions: PublishabilityAuction[]
  documents: Array<{
    isPublic: boolean
    reviewStatus: DocumentReviewStatus
  }>
}

export function collectPublishabilityIssues(
  input: PublishabilityInput
): ErrorDetail[] {
  const issues: ErrorDetail[] = []
  if (input.property.status !== 'DRAFT') {
    issues.push({
      path: 'property.status',
      message: 'Only DRAFT properties can be published'
    })
  }
  if (!input.property.addressLine.trim()) {
    issues.push({
      path: 'property.addressLine',
      message: 'Address is required'
    })
  }
  if (!input.property.city.trim()) {
    issues.push({ path: 'property.city', message: 'City is required' })
  }
  if (!input.property.stateCode.trim()) {
    issues.push({ path: 'property.stateCode', message: 'State is required' })
  }
  if (!input.property.propertyTypeCode.trim()) {
    issues.push({
      path: 'property.propertyTypeCode',
      message: 'Property type is required'
    })
  }
  if (!input.property.title?.trim()) {
    issues.push({ path: 'property.title', message: 'Title is required' })
  }
  if (!input.listings.some((listing) => listing.status === 'ACTIVE')) {
    issues.push({
      path: 'sourceListings',
      message: 'At least one ACTIVE source listing is required'
    })
  }
  issues.push(...auctionIssues(input.auctions))
  if (
    input.documents.some(
      (document) => document.isPublic && document.reviewStatus !== 'APPROVED'
    )
  ) {
    issues.push({
      path: 'documents',
      message: 'Public documents must have APPROVED review status'
    })
  }
  return issues
}

export function assertPropertyPublishable(input: PublishabilityInput): void {
  const details = collectPublishabilityIssues(input)
  if (details.length === 0) {
    return
  }
  throw new UnprocessableEntityError(
    'Property is not publishable',
    'PROPERTY_NOT_PUBLISHABLE',
    details
  )
}

function auctionIssues(auctions: PublishabilityAuction[]): ErrorDetail[] {
  const current = selectCurrentAuction(auctions)
  if (!current) {
    return [
      {
        path: 'auctions',
        message: 'At least one SCHEDULED, OPEN, or CLOSED auction is required'
      }
    ]
  }
  const issues: ErrorDetail[] = []
  if (current.reservePrice == null || current.reservePrice.toString() === '') {
    issues.push({
      path: 'auction.reservePrice',
      message: 'Reserve price is required'
    })
  }
  if (!current.auctionStartsAt) {
    issues.push({
      path: 'auction.auctionStartsAt',
      message: 'Auction start time is required'
    })
  }
  if (
    current.auctionStartsAt &&
    current.auctionEndsAt &&
    current.auctionEndsAt < current.auctionStartsAt
  ) {
    issues.push({
      path: 'auction.auctionEndsAt',
      message: 'Auction end must be on or after start'
    })
  }
  return issues
}
