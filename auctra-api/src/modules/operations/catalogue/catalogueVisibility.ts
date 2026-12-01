import {
  formatPropertyReference,
  formatAuctionReference
} from '../../../lib/reviewReference'

export type CatalogueApprovalStep = {
  cycle: number
  level: number
  status: string
  decidedByName?: string | null
}

export type WebsiteState = 'NOT_PUBLISHED' | 'PUBLISHED' | 'REMOVED'

type ClosableCase = { id: string; status: string; closedAt: Date | null }

/** Newest close first (no close time ranks first, as in Postgres DESC), then newest id. */
export function compareByLatestClose(left: ClosableCase, right: ClosableCase) {
  const leftClosed = left.closedAt?.getTime() ?? Infinity
  const rightClosed = right.closedAt?.getTime() ?? Infinity
  if (leftClosed !== rightClosed) return leftClosed > rightClosed ? -1 : 1
  return right.id.localeCompare(left.id)
}

/** The approved case behind the catalogue as it stands. Used everywhere one is picked. */
export function latestApprovedCase<T extends ClosableCase>(
  cases: T[]
): T | undefined {
  return cases
    .filter((reviewCase) => reviewCase.status === 'APPROVED')
    .sort(compareByLatestClose)[0]
}

/**
 * The review case behind the property as it stands: the latest approved one, so an
 * update still in review does not show its pending steps on the existing property.
 */
export function approvedReviewCase<
  T extends ClosableCase & { createdAt: Date }
>(cases: T[]): T | null {
  return (
    latestApprovedCase(cases) ??
    cases.reduce<T | null>(
      (best, current) =>
        !best || current.createdAt > best.createdAt ? current : best,
      null
    )
  )
}

/**
 * Property rows are only created by a final approval, so every property belongs on the
 * publishing desk, including while a later update case is still in review.
 */
export function isPublishingDeskVisible(status: string): boolean {
  return status === 'DRAFT' || status === 'ACTIVE' || status === 'ARCHIVED'
}

export function approvalProgress(steps: CatalogueApprovalStep[]): {
  completed: number
  total: number
} {
  if (steps.length === 0) {
    return { completed: 0, total: 0 }
  }
  const latestCycle = Math.max(...steps.map((step) => step.cycle))
  const cycleSteps = steps.filter((step) => step.cycle === latestCycle)
  return {
    completed: cycleSteps.filter((step) => step.status === 'APPROVED').length,
    total: cycleSteps.length
  }
}

export type PublishingStatus =
  'PUBLISHED' | 'READY' | 'UNPUBLISHED' | 'ARCHIVED'

/**
 * Publishing desk bucket.
 * ACTIVE → published. ARCHIVED → archived.
 * DRAFT with unpublishedAt → unpublished.
 * DRAFT without an unpublish time → ready (it exists, so it was approved).
 */
export function publishingStatusFromProperty(property: {
  status: string
  unpublishedAt?: Date | null
}): PublishingStatus | null {
  if (property.status === 'ACTIVE') {
    return 'PUBLISHED'
  }
  if (property.status === 'ARCHIVED') {
    return 'ARCHIVED'
  }
  if (property.status !== 'DRAFT') {
    return null
  }
  return property.unpublishedAt ? 'UNPUBLISHED' : 'READY'
}

export function websiteStateFromProperty(property: {
  status: string
  unpublishedAt?: Date | null
  archivedAt?: Date | null
}): WebsiteState {
  if (property.status === 'ACTIVE') {
    return 'PUBLISHED'
  }
  if (
    property.status === 'ARCHIVED' ||
    property.archivedAt ||
    property.unpublishedAt
  ) {
    return 'REMOVED'
  }
  return 'NOT_PUBLISHED'
}

export function propertyReference(property: {
  referenceNumber?: bigint | number | null
  publicId?: string
}): string {
  if (property.referenceNumber != null) {
    return formatPropertyReference(property.referenceNumber)
  }
  if (property.publicId) {
    const compact = property.publicId
      .replaceAll('-', '')
      .slice(-6)
      .toUpperCase()
    return `PROP-${compact}`
  }
  return ''
}

export function auctionReference(auction: {
  referenceNumber?: bigint | number | null
  publicId?: string
}): string {
  if (auction.referenceNumber != null) {
    return formatAuctionReference(auction.referenceNumber)
  }
  if (auction.publicId) {
    const compact = auction.publicId.replaceAll('-', '').slice(-6).toUpperCase()
    return `AUC-${compact}`
  }
  return ''
}

export function catalogueReference(
  prefix: 'PROP' | 'PRP' | 'AUC',
  publicId: string
) {
  const compact = publicId.replaceAll('-', '').slice(-6).toUpperCase()
  return `${prefix}-${compact}`
}
