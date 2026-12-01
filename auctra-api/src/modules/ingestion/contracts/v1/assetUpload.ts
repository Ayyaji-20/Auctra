import { z } from 'zod'
import {
  INGESTION_ASSET_FIELD_LIMITS,
  INGESTION_ASSET_UPLOAD
} from '../../ingestionAsset.constants'
import { sha256HexSchema } from './common'

export const ingestionAssetKindSchema = z.enum([
  'DOCUMENT',
  'PHOTO',
  'SOURCE_SNAPSHOT'
])

// this is used to get the upload url for a specific asset
export const mintIngestionAssetUploadUrlRequestSchema = z.object({
  assetKind: ingestionAssetKindSchema,
  crawlRunId: z.string().uuid(),
  recordKey: z
    .string()
    .min(1)
    .max(INGESTION_ASSET_FIELD_LIMITS.recordKeyMaxLength),
  originalFilename: z
    .string()
    .min(1)
    .max(INGESTION_ASSET_FIELD_LIMITS.originalFilenameMaxLength),
  mimeType: z
    .string()
    .min(1)
    .max(INGESTION_ASSET_FIELD_LIMITS.mimeTypeMaxLength),
  byteSize: z.number().int().min(1),
  checksumSha256: sha256HexSchema,
  sourceUrl: z.string().url().optional(),
  etag: z
    .string()
    .min(1)
    .max(INGESTION_ASSET_FIELD_LIMITS.etagMaxLength)
    .optional()
})

export const completeIngestionAssetUploadRequestSchema = z
  .object({
    assetId: z.string().uuid().optional(),
    storageBucket: z
      .string()
      .min(1)
      .max(INGESTION_ASSET_FIELD_LIMITS.storageBucketMaxLength)
      .optional(),
    storageKey: z
      .string()
      .min(1)
      .max(INGESTION_ASSET_FIELD_LIMITS.storageKeyMaxLength)
      .optional(),
    checksumSha256: sha256HexSchema.optional(),
    byteSize: z.number().int().min(0).optional()
  })
  .superRefine((value, ctx) => {
    if (value.assetId) {
      return
    }
    if (!value.storageBucket || !value.storageKey) {
      ctx.addIssue({
        code: 'custom',
        message:
          'storageBucket and storageKey are required when assetId is omitted',
        path: ['assetId']
      })
    }
  })

export const ingestionAssetUploadUrlResponseSchema = z.object({
  assetId: z.string().uuid(),
  storageBucket: z.string(),
  storageKey: z.string(),
  uploadRequired: z.boolean(),
  uploadUrl: z.string().url().nullable(),
  uploadMethod: z.literal(INGESTION_ASSET_UPLOAD.httpMethod).nullable(),
  uploadHeaders: z
    .object({
      'Content-Type': z.string()
    })
    .nullable(),
  expiresAt: z.string().nullable(),
  status: z.enum(['PENDING', 'COMPLETED'])
})

export const ingestionAssetCompleteResponseSchema = z.object({
  assetId: z.string().uuid(),
  storageBucket: z.string(),
  storageKey: z.string(),
  status: z.literal('COMPLETED'),
  byteSize: z.number().int().min(0),
  checksumSha256: z.string(),
  completedAt: z.string()
})

// this is used to define the asset kind schema for the lookup request
export const ingestionAssetLookupKindSchema = z.enum(['DOCUMENT', 'PHOTO'])

export const ingestionAssetLookupDecisionSchema = z.enum([
  'REUSE', // this means the asset is already present in the database
  'NEED_DOWNLOAD' // this means the asset is not present in the database and needs to be downloaded
])

// this is used to lookup the assets for a specific run
export const lookupIngestionAssetsRequestSchema = z.object({
  crawlRunId: z.string().uuid(),
  recordKey: z
    .string()
    .min(1)
    .max(INGESTION_ASSET_FIELD_LIMITS.recordKeyMaxLength),
  files: z
    .array(
      z.object({
        originalFilename: z
          .string()
          .min(1)
          .max(INGESTION_ASSET_FIELD_LIMITS.originalFilenameMaxLength),
        assetKind: ingestionAssetLookupKindSchema,
        mimeType: z
          .string()
          .min(1)
          .max(INGESTION_ASSET_FIELD_LIMITS.mimeTypeMaxLength),
        etag: z.string().min(1).max(INGESTION_ASSET_FIELD_LIMITS.etagMaxLength)
      })
    )
    .min(1)
    .max(INGESTION_ASSET_FIELD_LIMITS.lookupMaxFiles)
})

// response schema for the lookup request
export const ingestionAssetLookupFileResponseSchema = z.object({
  originalFilename: z.string(),
  assetKind: ingestionAssetLookupKindSchema,
  etag: z.string().nullable(),
  decision: ingestionAssetLookupDecisionSchema,
  storageBucket: z.string().nullable(),
  storageKey: z.string().nullable(),
  checksumSha256: z.string().nullable(),
  byteSize: z.number().int().min(0).nullable(),
  mimeType: z.string().nullable()
})

// response schema for the lookup request
export const ingestionAssetLookupResponseSchema = z.object({
  recordKey: z.string(),
  files: z.array(ingestionAssetLookupFileResponseSchema)
})

export type MintIngestionAssetUploadUrlRequest = z.infer<
  typeof mintIngestionAssetUploadUrlRequestSchema
>
export type CompleteIngestionAssetUploadRequest = z.infer<
  typeof completeIngestionAssetUploadRequestSchema
>
export type IngestionAssetUploadUrlResponse = z.infer<
  typeof ingestionAssetUploadUrlResponseSchema
>
export type IngestionAssetCompleteResponse = z.infer<
  typeof ingestionAssetCompleteResponseSchema
>
export type LookupIngestionAssetsRequest = z.infer<
  typeof lookupIngestionAssetsRequestSchema
>
export type IngestionAssetLookupResponse = z.infer<
  typeof ingestionAssetLookupResponseSchema
>
