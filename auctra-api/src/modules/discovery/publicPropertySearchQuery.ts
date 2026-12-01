import { Prisma } from '@prisma/client'
import type {
  ListPublicPropertiesFilters,
  PublicPropertySortOption
} from '../../interfaces/publicProperty.interface'
import type { PublicSearchOrder } from '../../dao/publicPropertySearch.dao'
import { DEFAULT_ASSET_CLASS } from '../ingestion/contracts/v1/common'

const DEFAULT_GEO_RADIUS_KM = 2
const MAX_SEARCH_TERMS = 10
const MIN_FUZZY_TERM_LENGTH = 4
const EARTH_RADIUS_KM = 6371.0088
const KM_PER_LAT_DEGREE = (2 * Math.PI * EARTH_RADIUS_KM) / 360
const MS_PER_DAY = 24 * 60 * 60 * 1_000
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1_000

// Sort keys must match the index expressions in migration 20261116180000_public_search_postgres.
const SEARCH_TEXT = Prisma.sql`p.search_text`
const STARTS_ASC_KEY = Prisma.sql`COALESCE(p.current_auction_starts_at, 'infinity'::timestamptz)`
const STARTS_DESC_KEY = Prisma.sql`COALESCE(p.current_auction_starts_at, '-infinity'::timestamptz)`
const PRICE_KEY = Prisma.sql`p.current_reserve_price`
const PUBLISHED_DESC_KEY = Prisma.sql`COALESCE(p.published_at, '-infinity'::timestamptz)`

const ASC = Prisma.raw('ASC')
const DESC = Prisma.raw('DESC')
const GREATER = Prisma.raw('>')
const LESS = Prisma.raw('<')
const TIMESTAMPTZ = Prisma.raw('timestamptz')
const NUMERIC = Prisma.raw('numeric')

const ORDERS: Record<PublicPropertySortOption, PublicSearchOrder> = {
  date_asc: {
    key: STARTS_ASC_KEY,
    direction: ASC,
    after: GREATER,
    valueType: TIMESTAMPTZ
  },
  date_desc: {
    key: STARTS_DESC_KEY,
    direction: DESC,
    after: LESS,
    valueType: TIMESTAMPTZ
  },
  price_asc: {
    key: PRICE_KEY,
    direction: ASC,
    after: GREATER,
    valueType: NUMERIC
  },
  price_desc: {
    key: PRICE_KEY,
    direction: DESC,
    after: LESS,
    valueType: NUMERIC
  },
  newest: {
    key: PUBLISHED_DESC_KEY,
    direction: DESC,
    after: LESS,
    valueType: TIMESTAMPTZ
  }
}

export function buildPublicSearchOrder(
  sort: PublicPropertySortOption | undefined
): PublicSearchOrder {
  return ORDERS[sort ?? 'date_asc']
}

export function searchTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  return [...new Set(words)].slice(0, MAX_SEARCH_TERMS)
}

function equals(column: string, value: string | undefined): Prisma.Sql[] {
  return value === undefined
    ? []
    : [Prisma.sql`lower(${Prisma.raw(column)}) = lower(${value})`]
}

// Filler words that would otherwise have to appear in every result.
const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'in',
  'at',
  'near',
  'of',
  'for',
  'to',
  'and',
  'with',
  'on',
  'sale',
  'auction',
  'auctions',
  'property',
  'properties'
])

/** One condition per word; every word must match (title, address, city, pincode, bank or a typo of them). */
function termMatch(term: string, fuzzy: boolean): Prisma.Sql {
  const matches = [
    Prisma.sql`${SEARCH_TEXT} @@ plainto_tsquery('simple', ${term})`
  ]
  const bankName = BANK_ALIASES[term]
  if (bankName) {
    // Matched as a phrase: single words like "india" would match everything.
    matches.push(
      Prisma.sql`${SEARCH_TEXT} @@ phraseto_tsquery('simple', ${bankName})`
    )
  }
  if (fuzzy && term.length >= MIN_FUZZY_TERM_LENGTH) {
    matches.push(
      Prisma.sql`${term} <% p.city`,
      Prisma.sql`${term} <% p.locality`,
      Prisma.sql`${term} <% p.title`
    )
  }
  return Prisma.sql`(${Prisma.join(matches, ' OR ')})`
}

function textConditions(
  query: string | undefined,
  fuzzy: boolean
): Prisma.Sql[] {
  if (query === undefined) {
    return []
  }
  const words = searchTerms(query)
  if (words.length === 0) {
    return [Prisma.sql`FALSE`]
  }
  return words
    .filter((word) => !STOP_WORDS.has(word))
    .map((word) => termMatch(word, fuzzy))
}

function locationConditions(
  filters: ListPublicPropertiesFilters
): Prisma.Sql[] {
  if (!filters.locationId) {
    return []
  }
  return [Prisma.sql`p.location_id = CAST(${filters.locationId} AS uuid)`]
}

function termConditions(filters: ListPublicPropertiesFilters): Prisma.Sql[] {
  return [
    ...equals('p.state_code', filters.stateCode),
    ...equals('p.city', filters.city),
    ...equals('p.locality', filters.locality),
    ...equals('p.property_type_code', filters.propertyType),
    ...equals('p.sub_type', filters.subType),
    ...equals('p.possession_status', filters.possessionStatus)
  ]
}

function priceConditions(filters: ListPublicPropertiesFilters): Prisma.Sql[] {
  const conditions: Prisma.Sql[] = []
  if (filters.reservePriceMin !== undefined) {
    conditions.push(
      Prisma.sql`p.current_reserve_price >= CAST(${filters.reservePriceMin} AS numeric)`
    )
  }
  if (filters.reservePriceMax !== undefined) {
    conditions.push(
      Prisma.sql`p.current_reserve_price <= CAST(${filters.reservePriceMax} AS numeric)`
    )
  }
  if (filters.emdMax !== undefined) {
    conditions.push(
      Prisma.sql`EXISTS (
        SELECT 1 FROM auctions a
        WHERE a.id = p.current_auction_id
          AND a.emd_amount <= CAST(${filters.emdMax} AS numeric)
      )`
    )
  }

  return conditions
}

/** Written on the active sort key so the sort index also serves the range. */
function auctionDateConditions(
  filters: ListPublicPropertiesFilters,
  now: Date
): Prisma.Sql[] {
  const startsAfter = filters.upcomingOnly ? now : filters.auctionStartsAfter
  const startsBefore = filters.auctionStartsBefore
  if (!startsAfter && !startsBefore) {
    return []
  }
  const key = filters.sort === 'date_desc' ? STARTS_DESC_KEY : STARTS_ASC_KEY
  const conditions = [
    Prisma.sql`${key} > '-infinity'::timestamptz`,
    Prisma.sql`${key} < 'infinity'::timestamptz`
  ]
  if (startsAfter) {
    conditions.push(Prisma.sql`${key} >= ${startsAfter}`)
  }
  if (startsBefore) {
    conditions.push(Prisma.sql`${key} <= ${startsBefore}`)
  }
  return conditions
}

function publicationConditions(
  filters: ListPublicPropertiesFilters,
  now: Date
): Prisma.Sql[] {
  if (filters.listedWithinDays === undefined) {
    return []
  }
  const cutoff = new Date(now.getTime() - filters.listedWithinDays * MS_PER_DAY)
  return [Prisma.sql`p.published_at >= ${cutoff}`]
}

function auctionMonthConditions(
  filters: ListPublicPropertiesFilters,
  now: Date
): Prisma.Sql[] {
  if (!filters.auctionMonth) {
    return []
  }
  const [yearStr, monthStr] = filters.auctionMonth.split('-')
  const year = Number(yearStr)
  const month = Number(monthStr)

  const monthStartUtc = new Date(Date.UTC(year, month - 1, 1) - IST_OFFSET_MS)
  const startUtc = monthStartUtc < now ? now : monthStartUtc
  const endUtc = new Date(Date.UTC(year, month, 1) - IST_OFFSET_MS)

  return [
    Prisma.sql`p.current_auction_starts_at >= ${startUtc}`,
    Prisma.sql`p.current_auction_starts_at < ${endUtc}`
  ]
}

function attributeConditions(
  filters: ListPublicPropertiesFilters
): Prisma.Sql[] {
  const conditions = [
    ...equals('p.furnishing', filters.furnishing),
    ...equals('p.floor', filters.floor),
    ...equals('p.total_floors', filters.totalFloors),
    ...equals('p.water_availability', filters.waterAvailability),
    ...equals('p.electricity_status', filters.electricityStatus)
  ]
  if (filters.rooms !== undefined) {
    conditions.push(Prisma.sql`p.rooms = ${filters.rooms}`)
  }
  if (filters.amenities?.length) {
    conditions.push(
      Prisma.sql`CAST(lower(CAST(p.amenities AS text)) AS text[]) @> CAST(${filters.amenities.map((a) => a.toLowerCase())} AS text[])`
    )
  }
  return conditions
}

/** Bounding box (uses the index), then the exact haversine distance. */
function geoConditions(filters: ListPublicPropertiesFilters): Prisma.Sql[] {
  if (filters.lat === undefined || filters.lng === undefined) {
    return []
  }
  const { lat, lng } = filters
  const radiusKm = filters.radiusKm ?? DEFAULT_GEO_RADIUS_KM
  const latDelta = radiusKm / KM_PER_LAT_DEGREE
  const lngDelta =
    radiusKm /
    (KM_PER_LAT_DEGREE * Math.max(Math.cos((lat * Math.PI) / 180), 0.01))
  return [
    Prisma.sql`p.latitude BETWEEN CAST(${lat - latDelta} AS numeric) AND CAST(${lat + latDelta} AS numeric)`,
    Prisma.sql`p.longitude BETWEEN CAST(${lng - lngDelta} AS numeric) AND CAST(${lng + lngDelta} AS numeric)`,
    Prisma.sql`2 * ${EARTH_RADIUS_KM} * asin(LEAST(1.0, sqrt(
      sin(radians(CAST(p.latitude AS double precision) - ${lat}) / 2) ^ 2
      + cos(radians(${lat})) * cos(radians(CAST(p.latitude AS double precision)))
      * sin(radians(CAST(p.longitude AS double precision) - ${lng}) / 2) ^ 2
    ))) <= ${radiusKm}`
  ]
}

const BANK_ALIASES: Record<string, string> = {
  sbi: 'State Bank of India',
  bob: 'Bank of Baroda',
  pnb: 'Punjab National Bank',
  cbi: 'Central Bank of India',
  cb: 'Canara Bank',
  ubi: 'Union Bank of India',
  boi: 'Bank of India',
  ib: 'Indian Bank',
  iob: 'Indian Overseas Bank',
  uco: 'UCO Bank',
  bom: 'Bank of Maharashtra',
  psb: 'Punjab & Sind Bank'
}

function bankConditions(filters: ListPublicPropertiesFilters): Prisma.Sql[] {
  if (!filters.bank) return []
  const resolved =
    BANK_ALIASES[filters.bank.trim().toLowerCase()] ?? filters.bank.trim()
  return [
    Prisma.sql`EXISTS (
      SELECT 1 FROM auctions a
      WHERE a.id = p.current_auction_id
        AND a.bank_name ILIKE ${'%' + resolved + '%'}
    )`
  ]
}

export function buildPublicSearchWhere(
  filters: ListPublicPropertiesFilters,
  options: { fuzzy: boolean; now: Date }
): Prisma.Sql {
  return Prisma.join(
    [
      Prisma.sql`p.status = 'ACTIVE'`,
      Prisma.sql`p.current_auction_id IS NOT NULL`,
      Prisma.sql`p.asset_class = CAST(${filters.assetClass ?? DEFAULT_ASSET_CLASS} AS asset_class)`,
      ...locationConditions(filters),
      ...termConditions(filters),
      ...priceConditions(filters),
      ...bankConditions(filters),
      ...auctionDateConditions(filters, options.now),
      ...publicationConditions(filters, options.now),
      ...auctionMonthConditions(filters, options.now),
      ...attributeConditions(filters),
      ...geoConditions(filters),
      ...textConditions(filters.query, options.fuzzy)
    ],
    ' AND '
  )
}
