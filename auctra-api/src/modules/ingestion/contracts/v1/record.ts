import { z } from 'zod'
import {
  areaSchema,
  assetClassSchema,
  auctionStatusSchema,
  identityStrategySchema,
  isoCalendarDateSchema,
  isoUtcTimestampSchema,
  moneySchema,
  propertyFacingSchema,
  propertyTypeSchema,
  sha256HexSchema
} from './common'
import { ingestionDocumentMetadataSchema } from './document'
import {
  ENVELOPE_ERROR_CODES,
  RECORD_ERROR_CODES,
  type RecordValidationError,
  type RecordValidationResult
} from './errors'
import { persistableSourceSnapshotSchema } from './sourceSnapshot'
import { LISTING_FIELD_MAX } from '../../../catalogue/listingFieldLimits'

export const bidIncrementSchema = moneySchema.extend({
  amount: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/)
})

export const ingestionRecordSchema = z.object({
  recordKey: z.string().min(1).max(160),
  sourceRecordId: z.string().min(1).max(255).nullish(),
  sourcePropertyId: z.string().max(255).nullish(),
  sourceUrl: z.string().url(),
  observedAt: isoUtcTimestampSchema,
  identity: z.object({
    strategy: identityStrategySchema,
    fallbackFingerprint: sha256HexSchema.nullish(),
    fingerprintVersion: z.string().max(20).nullish()
  }),
  hashes: z.object({
    listingHash: sha256HexSchema,
    auctionHash: sha256HexSchema,
    hashVersion: z.string().max(20)
  }),
  assetClass: assetClassSchema.optional(),
  property: z
    .object({
      propertyType: propertyTypeSchema.optional(),
      subType: z.string().max(LISTING_FIELD_MAX.subType).nullish(),
      title: z.string().nullish(),
      description: z.string().nullish(),
      possessionStatus: z
        .string()
        .max(LISTING_FIELD_MAX.possessionStatus)
        .nullish(),
      ownershipType: z.string().max(LISTING_FIELD_MAX.ownershipType).nullish(),
      ownershipOfProperty: z
        .string()
        .max(LISTING_FIELD_MAX.ownershipOfProperty)
        .nullish(),
      titleDeedType: z.string().max(LISTING_FIELD_MAX.titleDeedType).nullish(),
      ownerName: z.string().max(LISTING_FIELD_MAX.ownerName).nullish(),
      borrowerName: z.string().max(LISTING_FIELD_MAX.borrowerName).nullish(),
      borrowerAddress: z
        .string()
        .max(LISTING_FIELD_MAX.borrowerAddress)
        .nullish(),
      guarantorName: z.string().max(LISTING_FIELD_MAX.guarantorName).nullish(),
      guarantorAddress: z
        .string()
        .max(LISTING_FIELD_MAX.guarantorAddress)
        .nullish(),
      address: z
        .object({
          line1: z.string().min(1).optional(),
          locality: z.string().max(LISTING_FIELD_MAX.locality).nullish(),
          district: z.string().max(LISTING_FIELD_MAX.district).nullish(),
          city: z.string().min(1).max(LISTING_FIELD_MAX.city).optional(),
          state: z.string().min(1).max(LISTING_FIELD_MAX.state).optional(),
          postalCode: z.string().max(20).nullish(),
          country: z.string().length(2).default('IN')
        })
        .strict()
        .optional(),
      area: areaSchema.nullish(),
      builtUpArea: areaSchema.nullish(),
      carpetArea: areaSchema.nullish(),
      pricePerSqFeet: z
        .union([
          z.number(),
          z.string().regex(/^\d+(?:\.\d{1,2})?$/),
          moneySchema
        ])
        .nullish(),
      latitude: z.string().max(32).nullish(),
      longitude: z.string().max(32).nullish(),
      nearestLandmark: z
        .string()
        .max(LISTING_FIELD_MAX.nearestLandmark)
        .nullish(),
      isLoanAvailable: z.boolean().nullish(),
      isCorner: z.boolean().nullish(),
      facing: propertyFacingSchema.nullish(),
      furnishing: z.string().max(LISTING_FIELD_MAX.furnishing).nullish(),
      floor: z.string().max(LISTING_FIELD_MAX.floor).nullish(),
      totalFloors: z.string().max(LISTING_FIELD_MAX.totalFloors).nullish(),
      unitsOnFloor: z.number().int().min(0).nullish(),
      rooms: z.number().int().min(0).nullish(),
      bathrooms: z.number().int().min(0).nullish(),
      carParking: z.number().int().min(0).nullish(),
      amenities: z
        .array(z.string().min(1).max(LISTING_FIELD_MAX.amenity))
        .max(50)
        .nullish(),
      projectName: z.string().max(LISTING_FIELD_MAX.projectName).nullish(),
      developerName: z.string().max(LISTING_FIELD_MAX.developerName).nullish(),
      ageOfConstruction: z
        .union([
          z.string().max(LISTING_FIELD_MAX.ageOfConstruction),
          z.number().int().min(0)
        ])
        .nullish(),
      waterAvailability: z
        .string()
        .max(LISTING_FIELD_MAX.waterAvailability)
        .nullish(),
      electricityStatus: z
        .string()
        .max(LISTING_FIELD_MAX.electricityStatus)
        .nullish(),
      highlights: z.string().max(LISTING_FIELD_MAX.highlights).nullish(),
      symbolicPossessionOn: isoCalendarDateSchema.nullish(),
      physicalPossessionOn: isoCalendarDateSchema.nullish()
    })
    .strict(),
  auction: z
    .object({
      bankName: z.string().min(1).max(LISTING_FIELD_MAX.bankName).optional(),
      bankBranch: z.string().max(LISTING_FIELD_MAX.bankBranch).nullish(),
      bankAddress: z.string().max(LISTING_FIELD_MAX.bankAddress).nullish(),
      branchIfsc: z.string().max(15).nullish(),
      reservePrice: moneySchema.optional(),
      emdAmount: moneySchema.nullish(),
      indicativeMarketValue: z
        .union([
          moneySchema,
          z.number(),
          z.string().regex(/^\d+(?:\.\d{1,2})?$/)
        ])
        .nullish(),
      emdStartsAt: isoUtcTimestampSchema.nullish(),
      emdDeadlineAt: isoUtcTimestampSchema.nullish(),
      auctionStartsAt: isoUtcTimestampSchema.optional(),
      auctionEndsAt: isoUtcTimestampSchema.nullish(),
      inspectionAt: isoUtcTimestampSchema.nullish(),
      inspectionEndsAt: isoUtcTimestampSchema.nullish(),
      status: auctionStatusSchema.optional(),
      legalAction: z.string().max(LISTING_FIELD_MAX.legalAction).nullish(),
      sourceAuctionId: z.string().max(255).nullish(),
      generalOfficerName: z.string().max(500).nullish(),
      generalOfficerDesignation: z.string().max(500).nullish(),
      incrementPrice: bidIncrementSchema.nullish(),
      incrementPriceDuringExtension: bidIncrementSchema.nullish(),
      extensionTriggerWindowMinutes: z
        .number()
        .int()
        .min(0)
        .max(2147483647)
        .nullish(),
      extensionDurationMinutes: z
        .number()
        .int()
        .min(0)
        .max(2147483647)
        .nullish(),
      contactName: z.string().max(LISTING_FIELD_MAX.contactName).nullish(),
      contactPhone: z.string().max(LISTING_FIELD_MAX.contactPhone).nullish()
    })
    .strict(),
  documents: z.array(ingestionDocumentMetadataSchema).default([]),
  sourceSnapshot: z.lazy(() => persistableSourceSnapshotSchema.optional())
})

export type IngestionRecord = z.infer<typeof ingestionRecordSchema>

function safeMessageForCode(code: RecordValidationError['code']): string {
  switch (code) {
    case RECORD_ERROR_CODES.MISSING_REQUIRED_FIELD:
      return 'Required field is missing'
    case RECORD_ERROR_CODES.INVALID_FIELD_TYPE:
      return 'Field has an invalid type'
    case RECORD_ERROR_CODES.INVALID_ENUM_VALUE:
      return 'Field has an invalid enum value'
    case RECORD_ERROR_CODES.INVALID_MONEY_FORMAT:
      return 'Money amount must be a decimal string'
    case RECORD_ERROR_CODES.INVALID_TIMESTAMP:
      return 'Timestamp must be an ISO-8601 UTC string'
    case RECORD_ERROR_CODES.INVALID_URL:
      return 'URL must be a valid HTTP or HTTPS URL'
    case RECORD_ERROR_CODES.INVALID_HASH_FORMAT:
      return 'Hash must be a 64-character lowercase hex string'
    default:
      return 'Record validation failed'
  }
}

function classifyIssue(issue: z.ZodIssue): RecordValidationError {
  const path = issue.path.join('.') || 'record'

  if (
    issue.code === 'invalid_type' &&
    (issue.message.includes('received undefined') ||
      issue.message.includes('received null'))
  ) {
    return {
      code: RECORD_ERROR_CODES.MISSING_REQUIRED_FIELD,
      path,
      message: safeMessageForCode(RECORD_ERROR_CODES.MISSING_REQUIRED_FIELD)
    }
  }

  const code = issue.message.includes('ISO-8601')
    ? RECORD_ERROR_CODES.INVALID_TIMESTAMP
    : issue.message.includes('YYYY-MM-DD')
      ? RECORD_ERROR_CODES.INVALID_TIMESTAMP
      : issue.message.includes('URL')
        ? RECORD_ERROR_CODES.INVALID_URL
        : issue.message.includes('SHA-256')
          ? RECORD_ERROR_CODES.INVALID_HASH_FORMAT
          : issue.message.includes('decimal') ||
              issue.message.includes('Currency')
            ? RECORD_ERROR_CODES.INVALID_MONEY_FORMAT
            : issue.message.includes('enum') ||
                issue.message.includes('Invalid option')
              ? RECORD_ERROR_CODES.INVALID_ENUM_VALUE
              : issue.code === 'invalid_type'
                ? RECORD_ERROR_CODES.INVALID_FIELD_TYPE
                : RECORD_ERROR_CODES.MISSING_REQUIRED_FIELD

  return { code, path, message: safeMessageForCode(code) }
}

function validateIdentityRules(
  record: IngestionRecord
): RecordValidationError[] {
  const errors: RecordValidationError[] = []

  if (record.identity.strategy === 'SOURCE_ID') {
    if (!record.sourceRecordId) {
      errors.push({
        code: RECORD_ERROR_CODES.MISSING_REQUIRED_FIELD,
        path: 'sourceRecordId',
        message: 'Required when identity.strategy is SOURCE_ID'
      })
    }
  }

  if (record.identity.strategy === 'FINGERPRINT') {
    if (!record.identity.fallbackFingerprint) {
      errors.push({
        code: RECORD_ERROR_CODES.MISSING_REQUIRED_FIELD,
        path: 'identity.fallbackFingerprint',
        message: 'Required when identity.strategy is FINGERPRINT'
      })
    }
    if (!record.identity.fingerprintVersion) {
      errors.push({
        code: RECORD_ERROR_CODES.MISSING_REQUIRED_FIELD,
        path: 'identity.fingerprintVersion',
        message: 'Required when identity.strategy is FINGERPRINT'
      })
    }
  }

  return errors
}

export function validateRecord(value: unknown): RecordValidationResult {
  return checkRecord(value).result
}

export type CheckedRecord = {
  /** The parsed record when it matches the schema, even if a later rule failed; null otherwise. */
  record: IngestionRecord | null
  result: RecordValidationResult
}

/** Parses a record once and applies every rule; callers reuse `record` instead of parsing again. */
export function checkRecord(value: unknown): CheckedRecord {
  const parsed = ingestionRecordSchema.safeParse(value)
  if (!parsed.success) {
    return {
      record: null,
      result: {
        status: 'INVALID',
        errors: parsed.error.issues.map(classifyIssue)
      }
    }
  }
  return { record: parsed.data, result: recordRuleResult(parsed.data) }
}

function recordRuleResult(record: IngestionRecord): RecordValidationResult {
  const invalidReference = record.documents.some((document) =>
    document.sourceReferences?.some(
      (reference) =>
        reference.subjectScope === 'AUCTION' &&
        reference.sourceAuctionId !== record.auction.sourceAuctionId
    )
  )
  if (invalidReference) {
    return {
      status: 'INVALID',
      errors: [
        {
          code: RECORD_ERROR_CODES.INVALID_FIELD_TYPE,
          path: 'documents.sourceReferences',
          message: 'Auction document references must match the record event'
        }
      ]
    }
  }
  const identityErrors = validateIdentityRules(record)
  for (const field of [
    'incrementPrice',
    'incrementPriceDuringExtension'
  ] as const) {
    const rule = record.auction[field]
    const currency = record.auction.reservePrice?.currency ?? 'INR'
    if (rule && rule.currency !== currency) {
      identityErrors.push({
        code: RECORD_ERROR_CODES.INVALID_MONEY_FORMAT,
        path: `auction.${field}.currency`,
        message: 'Bid increment currency must match auction currency'
      })
    }
  }
  if (identityErrors.length > 0) {
    return { status: 'INVALID', errors: identityErrors }
  }

  return { status: 'VALID', errors: [] }
}

export { ENVELOPE_ERROR_CODES }
