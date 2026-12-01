import { z } from 'zod'
import { LISTING_FIELD_MAX } from '../modules/catalogue/listingFieldLimits'
import { assetClassSchema } from '../modules/ingestion/contracts/v1/common'
import {
  canonicalizePublicPropertyQuery,
  MAX_GEO_RADIUS_KM,
  refinePublicPropertyQueryAliases
} from './publicPropertyQueryAliases'

const optionalDateTime = z.string().datetime().optional()

const amenitiesQuerySchema = z
  .union([z.string().min(1), z.array(z.string().min(1))])
  .optional()
  .transform((value) => {
    if (value === undefined) {
      return undefined
    }
    const amenities = (Array.isArray(value) ? value : value.split(','))
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
    return amenities.length > 0 ? amenities : undefined
  })

const optionalPrice = z.coerce.number().nonnegative().optional()
const AUCTION_MONTH_PATTERN = /^\d{4}-\d{2}$/
const LOCATION_SLUG_MAX_LENGTH = 100
const MIN_LISTED_DAYS = 1
const MAX_LISTED_DAYS = 90

export const publicPropertySortSchema = z
  .enum([
    'date_asc',
    'date_desc',
    'price_asc',
    'price_desc',
    'newest',
    'soonest',
    'latest',
    'price_low_to_high',
    'price_high_to_low'
  ])
  .optional()
  .transform((value) => {
    if (!value) return undefined
    switch (value) {
      case 'soonest':
        return 'date_asc' as const
      case 'latest':
        return 'date_desc' as const
      case 'price_low_to_high':
        return 'price_asc' as const
      case 'price_high_to_low':
        return 'price_desc' as const
      default:
        return value as
          'date_asc' | 'date_desc' | 'price_asc' | 'price_desc' | 'newest'
    }
  })

export const listPublicPropertiesQuerySchema = z
  .object({
    q: z.string().min(1).max(2000).optional(),
    sort: publicPropertySortSchema,
    location: z.string().min(1).max(LOCATION_SLUG_MAX_LENGTH).optional(),
    stateCode: z.string().min(1).max(LISTING_FIELD_MAX.state).optional(),
    city: z.string().min(1).max(LISTING_FIELD_MAX.city).optional(),
    locality: z.string().min(1).max(LISTING_FIELD_MAX.locality).optional(),
    propertyType: z.string().min(1).max(50).optional(),
    subType: z.string().min(1).max(50).optional(),
    bank: z.string().min(1).max(100).optional(),
    assetClass: assetClassSchema.optional(),
    possessionStatus: z.string().min(1).max(50).optional(),
    lat: z.coerce.number().gte(-90).lte(90).optional(),
    lng: z.coerce.number().gte(-180).lte(180).optional(),
    radiusKm: z.coerce.number().gt(0).max(MAX_GEO_RADIUS_KM).optional(),
    radius: z.union([z.string().min(1), z.coerce.number()]).optional(),
    reservePriceMin: optionalPrice,
    reservePriceMax: optionalPrice,
    emdMax: optionalPrice,
    minPrice: optionalPrice,
    maxPrice: optionalPrice,
    auctionStartsAfter: optionalDateTime,
    auctionStartsBefore: optionalDateTime,
    auctionDate: z.enum(['this_week', 'this_month', 'any']).optional(),
    upcomingOnly: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    furnishing: z.string().min(1).max(LISTING_FIELD_MAX.furnishing).optional(),
    floor: z.string().min(1).max(LISTING_FIELD_MAX.floor).optional(),
    totalFloors: z
      .string()
      .min(1)
      .max(LISTING_FIELD_MAX.totalFloors)
      .optional(),
    rooms: z.coerce.number().int().min(0).optional(),
    amenities: amenitiesQuerySchema,
    waterAvailability: z
      .string()
      .min(1)
      .max(LISTING_FIELD_MAX.waterAvailability)
      .optional(),
    electricityStatus: z
      .string()
      .min(1)
      .max(LISTING_FIELD_MAX.electricityStatus)
      .optional(),
    listedWithinDays: z.coerce
      .number()
      .int()
      .min(MIN_LISTED_DAYS)
      .max(MAX_LISTED_DAYS)
      .optional(),
    auctionMonth: z
      .string()
      .regex(AUCTION_MONTH_PATTERN, 'auctionMonth must be in YYYY-MM format')
      .optional(),
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    refinePublicPropertyQueryAliases(value, ctx)
    const reservePriceMin = value.reservePriceMin ?? value.minPrice
    const reservePriceMax = value.reservePriceMax ?? value.maxPrice
    if (
      reservePriceMin !== undefined &&
      reservePriceMax !== undefined &&
      reservePriceMin > reservePriceMax
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['reservePriceMax'],
        message:
          'reservePriceMax must be greater than or equal to reservePriceMin'
      })
    }
    if (
      value.auctionStartsAfter &&
      value.auctionStartsBefore &&
      new Date(value.auctionStartsAfter).getTime() >=
        new Date(value.auctionStartsBefore).getTime()
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['auctionStartsBefore'],
        message: 'auctionStartsBefore must be after auctionStartsAfter'
      })
    }
    const hasLat = value.lat !== undefined
    const hasLng = value.lng !== undefined
    if (hasLat !== hasLng) {
      ctx.addIssue({
        code: 'custom',
        path: hasLat ? ['lng'] : ['lat'],
        message: 'lat and lng must be provided together'
      })
    }
  })
  .transform(canonicalizePublicPropertyQuery)

export const publicPropertyParamsSchema = z.object({
  publicId: z.string().uuid()
})
