export type FieldDiffEntryOut = {
  path: string
  candidateValue: unknown
  catalogueValue: unknown
  changed: boolean
}

export type CandidateDocumentSummaryOut = {
  count: number
  types: string[]
}

export type PossiblePropertyMatchOut = {
  propertyId: string
  publicId?: string
  propertyReference?: string
  reviewCaseId?: string
  reviewReference?: string
  title?: string
  bankName?: string
  auctionStartsAt?: string
  auctionStatus?: string
  addressSummary: string
  matchType: 'FINGERPRINT_EXACT' | 'LIKELY' | 'POSSIBLE'
  score: number
  reasons: string[]
  kind?: 'PROPERTY' | 'REVIEW_CASE'
}

export type ExistingCatalogueOut = {
  sourceListing: {
    id: string
    sourceRecordId: string | null
    sourceUrl: string
    status: string
    identityHash: string | null
    contentHash: string | null
    lastSeenAt: string
  } | null
  property: {
    id: string
    publicId: string
    /** Human reference, e.g. PROP-000001. */
    reference: string
    propertyTypeCode: string
    addressLine: string
    city: string
    stateCode: string
    postalCode: string | null
    title: string | null
    status: string
  } | null
  auction: {
    id: string
    publicId: string
    reservePrice: string
    currency: string
    emdAmount: string | null
    auctionStartsAt: string | null
    auctionEndsAt: string | null
    bankName: string | null
    status: string
  } | null
}
