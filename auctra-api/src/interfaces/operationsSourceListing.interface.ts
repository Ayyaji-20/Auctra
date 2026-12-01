import type { SourceListingStatus } from '@prisma/client'

export type OperationsSourceListingPropertySummary = {
  propertyId: string
  publicId: string
  propertyTypeCode: string
  addressLine: string
  city: string
  stateCode: string
  title: string | null
}

export type OperationsSourceListingSummaryOut = {
  sourceListingId: string
  sourceId: string
  sourceCode: string
  sourceRecordId: string | null
  sourceUrl: string
  status: SourceListingStatus
  version: number
  staleSinceRunId: string | null
  lastSeenAt: string
  firstSeenAt: string
  property: OperationsSourceListingPropertySummary
}

export type ListOperationsSourceListingsFilters = {
  status: SourceListingStatus
  sourceId?: string
  staleSinceRunId?: string
  city?: string
}

export type OperationsSourceListingListOut = {
  items: OperationsSourceListingSummaryOut[]
  total: number
}
