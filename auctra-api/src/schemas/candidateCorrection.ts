import { z } from 'zod'
import { bidIncrementSchema } from '../modules/ingestion/contracts/v1/record'
import { LISTING_FIELD_MAX } from '../modules/catalogue/listingFieldLimits'
import {
  areaSchema,
  assetClassSchema,
  auctionStatusSchema,
  isoCalendarDateSchema,
  isoUtcTimestampSchema,
  moneySchema,
  propertyFacingSchema,
  propertyTypeSchema
} from '../modules/ingestion/contracts/v1/common'

export const candidateCorrectionReasonCodeSchema = z.enum([
  'DATA_FIX',
  'FORMAT_FIX',
  'MISSING_FIELD',
  'OTHER'
])

const propertyAddressCorrectionSchema = z
  .object({
    line1: z.string().min(1).optional(),
    locality: z.string().max(LISTING_FIELD_MAX.locality).nullish().optional(),
    district: z.string().max(LISTING_FIELD_MAX.district).nullish().optional(),
    city: z.string().min(1).max(LISTING_FIELD_MAX.city).optional(),
    state: z.string().min(1).max(LISTING_FIELD_MAX.state).optional(),
    postalCode: z.string().max(20).nullish().optional(),
    country: z.string().length(2).optional()
  })
  .strict()

const propertyCorrectionSchema = z
  .object({
    propertyType: propertyTypeSchema.optional(),
    subType: z.string().max(LISTING_FIELD_MAX.subType).nullish().optional(),
    title: z.string().nullish().optional(),
    description: z.string().nullish().optional(),
    possessionStatus: z
      .string()
      .max(LISTING_FIELD_MAX.possessionStatus)
      .nullish()
      .optional(),
    ownershipType: z
      .string()
      .max(LISTING_FIELD_MAX.ownershipType)
      .nullish()
      .optional(),
    ownershipOfProperty: z
      .string()
      .max(LISTING_FIELD_MAX.ownershipOfProperty)
      .nullish()
      .optional(),
    titleDeedType: z
      .string()
      .max(LISTING_FIELD_MAX.titleDeedType)
      .nullish()
      .optional(),
    ownerName: z.string().max(LISTING_FIELD_MAX.ownerName).nullish().optional(),
    borrowerName: z
      .string()
      .max(LISTING_FIELD_MAX.borrowerName)
      .nullish()
      .optional(),
    borrowerAddress: z
      .string()
      .max(LISTING_FIELD_MAX.borrowerAddress)
      .nullish()
      .optional(),
    guarantorName: z
      .string()
      .max(LISTING_FIELD_MAX.guarantorName)
      .nullish()
      .optional(),
    guarantorAddress: z
      .string()
      .max(LISTING_FIELD_MAX.guarantorAddress)
      .nullish()
      .optional(),
    address: propertyAddressCorrectionSchema.optional(),
    area: areaSchema.nullish().optional(),
    builtUpArea: areaSchema.nullish().optional(),
    carpetArea: areaSchema.nullish().optional(),
    pricePerSqFeet: z
      .union([z.number(), z.string().regex(/^\d+(?:\.\d{1,2})?$/), moneySchema])
      .nullish()
      .optional(),
    latitude: z.string().max(32).nullish().optional(),
    longitude: z.string().max(32).nullish().optional(),
    nearestLandmark: z
      .string()
      .max(LISTING_FIELD_MAX.nearestLandmark)
      .nullish()
      .optional(),
    isLoanAvailable: z.boolean().nullish().optional(),
    isCorner: z.boolean().nullish().optional(),
    facing: propertyFacingSchema.nullish().optional(),
    furnishing: z
      .string()
      .max(LISTING_FIELD_MAX.furnishing)
      .nullish()
      .optional(),
    floor: z.string().max(LISTING_FIELD_MAX.floor).nullish().optional(),
    totalFloors: z
      .string()
      .max(LISTING_FIELD_MAX.totalFloors)
      .nullish()
      .optional(),
    unitsOnFloor: z.number().int().min(0).nullish().optional(),
    rooms: z.number().int().min(0).nullish().optional(),
    bathrooms: z.number().int().min(0).nullish().optional(),
    carParking: z.number().int().min(0).nullish().optional(),
    amenities: z
      .array(z.string().min(1).max(LISTING_FIELD_MAX.amenity))
      .max(50)
      .nullish()
      .optional(),
    projectName: z
      .string()
      .max(LISTING_FIELD_MAX.projectName)
      .nullish()
      .optional(),
    developerName: z
      .string()
      .max(LISTING_FIELD_MAX.developerName)
      .nullish()
      .optional(),
    ageOfConstruction: z
      .union([
        z.string().max(LISTING_FIELD_MAX.ageOfConstruction),
        z.number().int().min(0)
      ])
      .nullish()
      .optional(),
    waterAvailability: z
      .string()
      .max(LISTING_FIELD_MAX.waterAvailability)
      .nullish()
      .optional(),
    electricityStatus: z
      .string()
      .max(LISTING_FIELD_MAX.electricityStatus)
      .nullish()
      .optional(),
    highlights: z
      .string()
      .max(LISTING_FIELD_MAX.highlights)
      .nullish()
      .optional(),
    symbolicPossessionOn: isoCalendarDateSchema.nullish().optional(),
    physicalPossessionOn: isoCalendarDateSchema.nullish().optional()
  })
  .strict()

const auctionCorrectionSchema = z
  .object({
    bankName: z.string().min(1).max(LISTING_FIELD_MAX.bankName).optional(),
    bankBranch: z
      .string()
      .max(LISTING_FIELD_MAX.bankBranch)
      .nullish()
      .optional(),
    bankAddress: z
      .string()
      .max(LISTING_FIELD_MAX.bankAddress)
      .nullish()
      .optional(),
    branchIfsc: z.string().max(15).nullish().optional(),
    reservePrice: moneySchema.optional(),
    emdAmount: moneySchema.nullish().optional(),
    indicativeMarketValue: z
      .union([moneySchema, z.number(), z.string().regex(/^\d+(?:\.\d{1,2})?$/)])
      .nullish()
      .optional(),
    emdStartsAt: isoUtcTimestampSchema.nullish().optional(),
    emdDeadlineAt: isoUtcTimestampSchema.nullish().optional(),
    auctionStartsAt: isoUtcTimestampSchema.optional(),
    auctionEndsAt: isoUtcTimestampSchema.nullish().optional(),
    inspectionAt: isoUtcTimestampSchema.nullish().optional(),
    inspectionEndsAt: isoUtcTimestampSchema.nullish().optional(),
    status: auctionStatusSchema.optional(),
    legalAction: z
      .string()
      .max(LISTING_FIELD_MAX.legalAction)
      .nullish()
      .optional(),
    sourceAuctionId: z.string().max(255).nullish().optional(),
    generalOfficerName: z.string().max(500).nullish().optional(),
    generalOfficerDesignation: z.string().max(500).nullish().optional(),
    incrementPrice: bidIncrementSchema.nullish().optional(),
    incrementPriceDuringExtension: bidIncrementSchema.nullish().optional(),
    extensionTriggerWindowMinutes: z
      .number()
      .int()
      .min(0)
      .max(2147483647)
      .nullish()
      .optional(),
    extensionDurationMinutes: z
      .number()
      .int()
      .min(0)
      .max(2147483647)
      .nullish()
      .optional(),
    contactName: z
      .string()
      .max(LISTING_FIELD_MAX.contactName)
      .nullish()
      .optional(),
    contactPhone: z
      .string()
      .max(LISTING_FIELD_MAX.contactPhone)
      .nullish()
      .optional()
  })
  .strict()

export const candidateCorrectionPatchSchema = z
  .object({
    assetClass: assetClassSchema.optional(),
    property: propertyCorrectionSchema.optional(),
    auction: auctionCorrectionSchema.optional()
  })
  .strict()
  .refine(
    (value) =>
      value.assetClass !== undefined ||
      value.property !== undefined ||
      value.auction !== undefined,
    { message: 'At least one correction is required' }
  )

export const correctCandidateBodySchema = z
  .object({
    version: z.number().int().positive(),
    reasonCode: candidateCorrectionReasonCodeSchema,
    reasonNote: z.string().max(500).optional(),
    corrections: candidateCorrectionPatchSchema
  })
  .strict()

export type CandidateCorrectionPatch = z.infer<
  typeof candidateCorrectionPatchSchema
>
export type CorrectCandidateBody = z.infer<typeof correctCandidateBodySchema>
