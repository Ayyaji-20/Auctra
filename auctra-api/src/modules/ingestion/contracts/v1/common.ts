import { z } from 'zod'
import { V1_CONTRACT_VERSION } from './limits'

export const isoUtcTimestampSchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/,
    'Timestamp must be ISO-8601 UTC'
  )

export const isoCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')

export const sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/, 'Hash must be lower-case SHA-256 hex')

export const moneySchema = z.object({
  amount: z
    .string()
    .regex(/^\d+(?:\.\d{1,2})?$/, 'Amount must be a decimal string'),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, 'Currency must be ISO-4217')
    .default('INR')
})

export const areaSchema = z.object({
  value: z
    .string()
    .regex(/^\d+(?:\.\d{1,2})?$/, 'Area value must be a decimal string'),
  unit: z.enum([
    'SQ_FT',
    'SQ_M',
    'SQ_YARD',
    'ACRE',
    'HECTARE',
    'CENT',
    'DECIMAL',
    'GUNTHA',
    'KANAL',
    'MARLA',
    'BIGHA'
  ])
})

export const contractVersionField = z.literal(V1_CONTRACT_VERSION)

export const crawlRunModeSchema = z.enum([
  'INVENTORY',
  'TARGETED',
  'DEVELOPMENT'
])

export const identityStrategySchema = z.enum(['SOURCE_ID', 'FINGERPRINT'])

export const propertyTypeSchema = z.enum([
  'RESIDENTIAL',
  'COMMERCIAL',
  'INDUSTRIAL',
  'AGRICULTURAL',
  'OTHER'
])

export const propertyFacingSchema = z.enum([
  'N',
  'NE',
  'E',
  'SE',
  'S',
  'SW',
  'W',
  'NW'
])

export const assetClassSchema = z.enum(['PROPERTY', 'VEHICLE', 'MACHINERY'])

export type AssetClassValue = z.infer<typeof assetClassSchema>

export const DEFAULT_ASSET_CLASS: AssetClassValue = 'PROPERTY'

export function resolveAssetClass(value: unknown): AssetClassValue {
  const parsed = assetClassSchema.safeParse(value)
  return parsed.success ? parsed.data : DEFAULT_ASSET_CLASS
}

export const auctionStatusSchema = z.enum([
  'DRAFT',
  'SCHEDULED',
  'OPEN',
  'CLOSED',
  'CANCELLED'
])

export const recordResultStatusSchema = z.enum(['VALID', 'INVALID'])

export function hasContractVersion(
  value: unknown
): value is { contractVersion: unknown } {
  return (
    typeof value === 'object' && value !== null && 'contractVersion' in value
  )
}
