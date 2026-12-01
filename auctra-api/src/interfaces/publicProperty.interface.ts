import type { AssetClassValue } from '../modules/ingestion/contracts/v1/common'

export type PublicPropertyAssetOut = {
  publicId: string
  type: string
  filename: string
  mimeType: string
  byteSize: string
  url: string | null
}

export type PublicPropertyAuctionStatus = 'UPCOMING' | 'LIVE' | 'CLOSED'

export type PublicPropertyCardAuctionOut = {
  publicId: string
  startsAt: string | null
  endsAt: string | null
  status: PublicPropertyAuctionStatus
}

export type PublicPropertyBankOut = {
  name: string
}

export type PublicPropertyAreaOut = {
  value: string
  unit: string
}

export type PublicPropertyListItemOut = {
  publicId: string
  title: string
  address: {
    locality: string | null
    city: string | null
    stateCode: string | null
  }
  propertyType: string
  reservePrice: string
  currency: string
  emdAmount: string | null
  area: PublicPropertyAreaOut | null
  possessionStatus: string | null
  bankName: string | null
  auction: PublicPropertyCardAuctionOut | null
  thumbnailUrl: string | null
}

export type PublicPropertySpecsOut = {
  builtUpArea: PublicPropertyAreaOut | null
  carpetArea: PublicPropertyAreaOut | null
  isLoanAvailable?: boolean | null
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
}

export type PublicPropertyDetailOut = Omit<
  PublicPropertyListItemOut,
  'auction' | 'reservePrice' | 'emdAmount' | 'currency' | 'bankName'
> & {
  description: string | null
  assetClass: AssetClassValue
  subType: string | null
  ownershipType: string | null
  titleDeedType: string | null
  location: {
    district: string | null
    nearestLandmark: string | null
    surveyNumber: string | null
    unitNumber: string | null
    latitude: string | null
    longitude: string | null
  }
  area: PublicPropertyAreaOut | null
  specs: PublicPropertySpecsOut
  highlights: string | null
  possessionStatus: string | null
  symbolicPossessionOn: string | null
  physicalPossessionOn: string | null
  auction: {
    publicId: string
    reservePrice: string
    emdAmount: string | null
    currency: string
    startsAt: string | null
    endsAt: string | null
    emdStartsAt: string | null
    emdDeadlineAt: string | null
    inspectionAt: string | null
    inspectionEndsAt: string | null
    noticeDate: string | null
    bankName: string | null
    generalOfficerName?: string | null
    generalOfficerDesignation?: string | null
    incrementPrice?: string | null
    incrementPriceDuringExtension?: string | null
    extensionTriggerWindowMinutes?: number | null
    extensionDurationMinutes?: number | null
    bankBranch: string | null
    bankAddress: string | null
    branchIfsc: string | null
    legalAction: string | null
    status: PublicPropertyAuctionStatus
  }
  photos: PublicPropertyAssetOut[]
  documents: PublicPropertyAssetOut[]
}

export type PublicPropertyListOut = {
  items: PublicPropertyListItemOut[]
  total: number
}

export type PublicPropertySortOption =
  'date_asc' | 'date_desc' | 'price_asc' | 'price_desc' | 'newest'

export type ListPublicPropertiesFilters = {
  query?: string
  locationId?: string
  stateCode?: string
  city?: string
  locality?: string
  propertyType?: string
  subType?: string
  bank?: string
  assetClass?: AssetClassValue
  possessionStatus?: string
  lat?: number
  lng?: number
  radiusKm?: number
  reservePriceMin?: number
  reservePriceMax?: number
  emdMax?: number
  auctionStartsAfter?: Date
  auctionStartsBefore?: Date
  upcomingOnly?: boolean
  furnishing?: string
  floor?: string
  totalFloors?: string
  rooms?: number
  amenities?: string[]
  waterAvailability?: string
  electricityStatus?: string
  listedWithinDays?: number
  auctionMonth?: string
  sort?: PublicPropertySortOption
}
