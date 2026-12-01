import type {
  EffectiveAuction,
  EffectiveProperty
} from '../../schemas/effectiveRecord'

/**
 * The catalogue fields a reviewer can correct and compare, in one place.
 * Each entry names the record path and how to read a comparable value from the
 * candidate record and from the stored catalogue row. Adding a field here adds
 * it to the field diff and to the correction allowlist.
 */

type DecimalText = { toString(): string } | string

export type CataloguePropertySnapshot = {
  propertyTypeCode: string
  addressLine: string
  locality?: string | null
  city: string
  district?: string | null
  stateCode: string
  postalCode: string | null
  countryCode?: string | null
  title: string | null
  description?: string | null
  possessionStatus?: string | null
  subType?: string | null
  ownershipType?: string | null
  ownershipOfProperty?: string | null
  titleDeedType?: string | null
  ownerName?: string | null
  borrowerName?: string | null
  borrowerAddress?: string | null
  guarantorName?: string | null
  guarantorAddress?: string | null
  areaValue?: DecimalText | null
  areaUnit?: string | null
  builtUpAreaValue?: DecimalText | null
  builtUpAreaUnit?: string | null
  carpetAreaValue?: DecimalText | null
  carpetAreaUnit?: string | null
  pricePerSqFeet?: DecimalText | { amount?: string } | number | null
  latitude?: DecimalText | null
  longitude?: DecimalText | null
  nearestLandmark?: string | null
  isLoanAvailable?: boolean | null
  isCorner?: boolean | null
  facing?: string | null
  furnishing?: string | null
  floor?: string | null
  totalFloors?: string | null
  unitsOnFloor?: number | null
  rooms?: number | null
  bathrooms?: number | null
  carParking?: number | null
  amenities?: string[] | null
  projectName?: string | null
  developerName?: string | null
  ageOfConstruction?: string | null
  waterAvailability?: string | null
  electricityStatus?: string | null
  highlights?: string | null
  symbolicPossessionOn?: Date | null
  physicalPossessionOn?: Date | null
}

export type CatalogueAuctionSnapshot = {
  reservePrice: { toString(): string }
  currency: string
  emdAmount: { toString(): string } | null
  indicativeMarketValue?:
    DecimalText | { amount?: string; currency?: string } | number | null
  auctionStartsAt: Date | null
  auctionEndsAt: Date | null
  emdStartsAt?: Date | null
  emdDeadlineAt?: Date | null
  inspectionAt?: Date | null
  inspectionEndsAt?: Date | null
  bankName: string | null
  bankBranch?: string | null
  bankAddress?: string | null
  branchIfsc?: string | null
  legalAction?: string | null
  generalOfficerName?: string | null
  generalOfficerDesignation?: string | null
  incrementPrice?: DecimalText | null
  incrementPriceDuringExtension?: DecimalText | null
  extensionTriggerWindowMinutes?: number | null
  extensionDurationMinutes?: number | null
  contactName?: string | null
  contactPhone?: string | null
  sourceAuctionId?: string | null
  status: string
}

export type CatalogueField<Candidate, Snapshot> = {
  path: string
  candidate: (candidate: Candidate, catalogue: Snapshot) => unknown
  catalogue: (catalogue: Snapshot) => unknown
}

type PropertyField = CatalogueField<
  EffectiveProperty,
  CataloguePropertySnapshot
>
type AuctionField = CatalogueField<EffectiveAuction, CatalogueAuctionSnapshot>

type MoneyLike = { amount?: string; currency?: string } | null | undefined
type AreaLike = { value?: string; unit?: string } | null | undefined
type DecimalLike =
  | number
  | string
  | { amount?: string; currency?: string; toString?: () => string }
  | { toString(): string }
  | null
  | undefined

function moneyString(value: MoneyLike): string | null {
  if (!value?.amount) {
    return null
  }
  return `${value.amount} ${value.currency ?? 'INR'}`
}

function decimalText(value: DecimalLike): string | null {
  if (value == null) {
    return null
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed === '' ? null : trimmed
  }
  if ('amount' in value && value.amount) {
    return value.amount.trim()
  }
  if ('toString' in value && typeof value.toString === 'function') {
    const text = value.toString()
    return text === '[object Object]' ? null : text
  }
  return null
}

/** Plain decimal with trailing zeros removed, so 4500.5 and 4500.50 compare equal. */
function plainDecimal(value: DecimalLike): string | null {
  const text = decimalText(value)
  if (text == null || !/^-?\d+(?:\.\d+)?$/.test(text)) {
    return null
  }
  const [whole, fraction = ''] = text.split('.')
  const trimmed = fraction.replace(/0+$/, '')
  return trimmed ? `${whole}.${trimmed}` : whole
}

function indicativeMoney(value: DecimalLike, currency: string): string | null {
  const amount = plainDecimal(value)
  if (amount == null) {
    return null
  }
  const stated =
    typeof value === 'object' && value && 'currency' in value && value.currency
      ? value.currency
      : currency
  return `${amount} ${stated}`
}

function decimalString(value: DecimalText | null | undefined): string | null {
  if (value == null) {
    return null
  }
  return typeof value === 'string' ? value : value.toString()
}

function dateString(value: Date | null | undefined): string | null {
  return value == null ? null : value.toISOString()
}

function calendarDateString(
  value: Date | string | null | undefined
): string | null {
  if (value == null) {
    return null
  }
  if (typeof value === 'string') {
    return value.slice(0, 10)
  }
  return value.toISOString().slice(0, 10)
}

function areaShape(
  value: DecimalText | null | undefined,
  unit: string | null | undefined
): { value: string; unit: string } | null {
  if (value == null || unit == null) {
    return null
  }
  return { value: decimalString(value)!, unit }
}

function candidateArea(area: AreaLike): { value: string; unit: string } | null {
  if (!area?.value || !area.unit) {
    return null
  }
  return { value: area.value, unit: area.unit }
}

function ageText(value: string | number | null | undefined): string | null {
  return value == null ? null : String(value)
}

/** Same name on both sides, missing values compared as null. */
function sameProperty(
  key: keyof EffectiveProperty & keyof CataloguePropertySnapshot
): PropertyField {
  return {
    path: `property.${key}`,
    candidate: (property) => property[key] ?? null,
    catalogue: (catalogue) => catalogue[key] ?? null
  }
}

function sameAuction(
  key: keyof EffectiveAuction & keyof CatalogueAuctionSnapshot
): AuctionField {
  return {
    path: `auction.${key}`,
    candidate: (auction) => auction[key] ?? null,
    catalogue: (catalogue) => catalogue[key] ?? null
  }
}

/** Values passed through as they are (an absent value stays absent). */
function rawAuction(
  key: keyof EffectiveAuction & keyof CatalogueAuctionSnapshot
): AuctionField {
  return {
    path: `auction.${key}`,
    candidate: (auction) => auction[key],
    catalogue: (catalogue) => catalogue[key]
  }
}

function addressField(
  key: keyof NonNullable<EffectiveProperty['address']>,
  catalogue: (catalogue: CataloguePropertySnapshot) => unknown
): PropertyField {
  return {
    path: `property.address.${key}`,
    candidate: (property) => property.address?.[key] ?? null,
    catalogue
  }
}

function areaField(
  key: 'area' | 'builtUpArea' | 'carpetArea',
  value: (
    catalogue: CataloguePropertySnapshot
  ) => DecimalText | null | undefined,
  unit: (catalogue: CataloguePropertySnapshot) => string | null | undefined
): PropertyField {
  return {
    path: `property.${key}`,
    candidate: (property) => candidateArea(property[key]),
    catalogue: (catalogue) => areaShape(value(catalogue), unit(catalogue))
  }
}

function dateField(
  key:
    | 'auctionStartsAt'
    | 'auctionEndsAt'
    | 'emdStartsAt'
    | 'emdDeadlineAt'
    | 'inspectionAt'
    | 'inspectionEndsAt'
): AuctionField {
  return {
    path: `auction.${key}`,
    candidate: (auction) => auction[key] ?? null,
    catalogue: (catalogue) => dateString(catalogue[key])
  }
}

function incrementField(
  key: 'incrementPrice' | 'incrementPriceDuringExtension'
): AuctionField {
  return {
    path: `auction.${key}`,
    candidate: (auction, catalogue) =>
      indicativeMoney(auction[key], catalogue.currency),
    catalogue: (catalogue) =>
      indicativeMoney(catalogue[key], catalogue.currency)
  }
}

export const PROPERTY_FIELDS: readonly PropertyField[] = [
  {
    path: 'property.propertyType',
    candidate: (property) => property.propertyType ?? null,
    catalogue: (catalogue) => catalogue.propertyTypeCode
  },
  sameProperty('subType'),
  sameProperty('title'),
  sameProperty('description'),
  addressField('line1', (catalogue) => catalogue.addressLine),
  addressField('locality', (catalogue) => catalogue.locality ?? null),
  addressField('district', (catalogue) => catalogue.district ?? null),
  addressField('city', (catalogue) => catalogue.city),
  {
    path: 'property.address.state',
    candidate: (property) =>
      property.address?.state != null ? String(property.address.state) : null,
    catalogue: (catalogue) => catalogue.stateCode
  },
  addressField('postalCode', (catalogue) => catalogue.postalCode),
  addressField('country', (catalogue) => catalogue.countryCode ?? null),
  areaField(
    'area',
    (catalogue) => catalogue.areaValue,
    (catalogue) => catalogue.areaUnit
  ),
  areaField(
    'builtUpArea',
    (catalogue) => catalogue.builtUpAreaValue,
    (catalogue) => catalogue.builtUpAreaUnit
  ),
  areaField(
    'carpetArea',
    (catalogue) => catalogue.carpetAreaValue,
    (catalogue) => catalogue.carpetAreaUnit
  ),
  {
    path: 'property.pricePerSqFeet',
    candidate: (property) => plainDecimal(property.pricePerSqFeet),
    catalogue: (catalogue) => plainDecimal(catalogue.pricePerSqFeet)
  },
  sameProperty('possessionStatus'),
  sameProperty('ownershipType'),
  sameProperty('ownershipOfProperty'),
  sameProperty('titleDeedType'),
  sameProperty('ownerName'),
  sameProperty('borrowerName'),
  sameProperty('borrowerAddress'),
  sameProperty('guarantorName'),
  sameProperty('guarantorAddress'),
  {
    path: 'property.latitude',
    candidate: (property) => property.latitude ?? null,
    catalogue: (catalogue) => decimalString(catalogue.latitude)
  },
  {
    path: 'property.longitude',
    candidate: (property) => property.longitude ?? null,
    catalogue: (catalogue) => decimalString(catalogue.longitude)
  },
  sameProperty('nearestLandmark'),
  {
    path: 'property.isLoanAvailable',
    candidate: (property) => property.isLoanAvailable,
    catalogue: (catalogue) => catalogue.isLoanAvailable
  },
  sameProperty('isCorner'),
  sameProperty('facing'),
  sameProperty('furnishing'),
  sameProperty('floor'),
  sameProperty('totalFloors'),
  sameProperty('unitsOnFloor'),
  sameProperty('rooms'),
  sameProperty('bathrooms'),
  sameProperty('carParking'),
  {
    path: 'property.amenities',
    candidate: (property) => property.amenities ?? [],
    catalogue: (catalogue) => catalogue.amenities ?? []
  },
  sameProperty('projectName'),
  sameProperty('developerName'),
  {
    path: 'property.ageOfConstruction',
    candidate: (property) => ageText(property.ageOfConstruction),
    catalogue: (catalogue) => catalogue.ageOfConstruction ?? null
  },
  sameProperty('waterAvailability'),
  sameProperty('electricityStatus'),
  sameProperty('highlights'),
  {
    path: 'property.symbolicPossessionOn',
    candidate: (property) => calendarDateString(property.symbolicPossessionOn),
    catalogue: (catalogue) => calendarDateString(catalogue.symbolicPossessionOn)
  },
  {
    path: 'property.physicalPossessionOn',
    candidate: (property) => calendarDateString(property.physicalPossessionOn),
    catalogue: (catalogue) => calendarDateString(catalogue.physicalPossessionOn)
  }
]

export const AUCTION_FIELDS: readonly AuctionField[] = [
  {
    path: 'auction.reservePrice',
    candidate: (auction) => moneyString(auction.reservePrice as MoneyLike),
    catalogue: (catalogue) =>
      `${decimalString(catalogue.reservePrice)} ${catalogue.currency}`
  },
  {
    path: 'auction.emdAmount',
    candidate: (auction) => moneyString(auction.emdAmount as MoneyLike),
    catalogue: (catalogue) =>
      catalogue.emdAmount
        ? `${decimalString(catalogue.emdAmount)} ${catalogue.currency}`
        : null
  },
  {
    path: 'auction.indicativeMarketValue',
    candidate: (auction, catalogue) =>
      indicativeMoney(auction.indicativeMarketValue, catalogue.currency),
    catalogue: (catalogue) =>
      indicativeMoney(catalogue.indicativeMarketValue, catalogue.currency)
  },
  dateField('auctionStartsAt'),
  dateField('auctionEndsAt'),
  dateField('emdStartsAt'),
  dateField('emdDeadlineAt'),
  dateField('inspectionAt'),
  dateField('inspectionEndsAt'),
  sameAuction('bankName'),
  sameAuction('bankBranch'),
  sameAuction('bankAddress'),
  sameAuction('branchIfsc'),
  sameAuction('legalAction'),
  sameAuction('sourceAuctionId'),
  sameAuction('status'),
  rawAuction('generalOfficerName'),
  rawAuction('generalOfficerDesignation'),
  incrementField('incrementPrice'),
  incrementField('incrementPriceDuringExtension'),
  rawAuction('extensionTriggerWindowMinutes'),
  rawAuction('extensionDurationMinutes'),
  sameAuction('contactName'),
  sameAuction('contactPhone')
]

/** Every path a reviewer may correct. */
export const CORRECTABLE_PATHS: readonly string[] = [
  'assetClass',
  ...PROPERTY_FIELDS.map((field) => field.path),
  ...AUCTION_FIELDS.map((field) => field.path)
]
