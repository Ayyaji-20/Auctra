import type {
  ObservationResolution,
  Property,
  SourceListing
} from '@prisma/client'

export type CatalogueLinks = {
  propertyId: string
  sourceListingId: string
  auctionId: string | null
}

export type CandidateApprovalContext = {
  sourceId: string
  linkedProperty: Property | null
  linkedSourceListing: SourceListing | null
  linkedPropertyId: string | null
  linkedSourceListingId: string | null
  observationResolution: ObservationResolution | null
}
