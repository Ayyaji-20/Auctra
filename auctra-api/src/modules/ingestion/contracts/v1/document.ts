import { z } from 'zod'
import { isPlainObject } from '../../../../shared/objects'
import { INGESTION_DOCUMENT_FIELD_LIMITS } from '../../ingestionAsset.constants'
import { sha256HexSchema } from './common'

const sourceReferenceFields = {
  sourceDocumentId: z.string().min(1).max(2048),
  sourceUrl: z.string().url()
}

export const documentSourceReferenceSchema = z.discriminatedUnion(
  'subjectScope',
  [
    z
      .object({ ...sourceReferenceFields, subjectScope: z.literal('PROPERTY') })
      .strict(),
    z
      .object({
        ...sourceReferenceFields,
        subjectScope: z.literal('AUCTION'),
        sourceAuctionId: z.string().min(1).max(255)
      })
      .strict()
  ]
)

export const documentSourceReferencesSchema = z
  .array(documentSourceReferenceSchema)
  .max(100)

function normalizeDocumentInput(value: unknown): unknown {
  if (!isPlainObject(value)) {
    return value
  }

  const documentType =
    typeof value.documentType === 'string'
      ? value.documentType
      : typeof value.type === 'string'
        ? value.type
        : undefined

  if (!documentType) {
    return value
  }

  return {
    ...value,
    documentType
  }
}

export const ingestionDocumentMetadataSchema = z.preprocess(
  normalizeDocumentInput,
  z.object({
    documentType: z
      .string()
      .min(1)
      .max(INGESTION_DOCUMENT_FIELD_LIMITS.documentTypeMaxLength),
    sourceReferences: documentSourceReferencesSchema.optional(),
    sourceUrl: z.string().url().optional(),
    url: z.string().url().optional(),
    originalFilename: z
      .string()
      .min(1)
      .max(INGESTION_DOCUMENT_FIELD_LIMITS.originalFilenameMaxLength)
      .optional(),
    mimeType: z
      .string()
      .min(1)
      .max(INGESTION_DOCUMENT_FIELD_LIMITS.mimeTypeMaxLength)
      .optional(),
    checksumSha256: sha256HexSchema.optional(),
    storageBucket: z
      .string()
      .min(1)
      .max(INGESTION_DOCUMENT_FIELD_LIMITS.storageBucketMaxLength)
      .optional(),
    storageKey: z
      .string()
      .min(1)
      .max(INGESTION_DOCUMENT_FIELD_LIMITS.storageKeyMaxLength)
      .optional(),
    byteSize: z.number().int().min(0).optional(),
    isPrimary: z.boolean().nullish()
  })
)

export const documentSourceOriginSchema = z.enum(['SCRAPED', 'ADMIN'])

export const persistableDocumentMetadataSchema = z.object({
  documentType: z
    .string()
    .min(1)
    .max(INGESTION_DOCUMENT_FIELD_LIMITS.documentTypeMaxLength),
  sourceOrigin: documentSourceOriginSchema.optional(),
  sourceReferences: documentSourceReferencesSchema.optional(),
  originalFilename: z
    .string()
    .min(1)
    .max(INGESTION_DOCUMENT_FIELD_LIMITS.originalFilenameMaxLength),
  mimeType: z
    .string()
    .min(1)
    .max(INGESTION_DOCUMENT_FIELD_LIMITS.mimeTypeMaxLength),
  checksumSha256: sha256HexSchema,
  storageBucket: z
    .string()
    .min(1)
    .max(INGESTION_DOCUMENT_FIELD_LIMITS.storageBucketMaxLength),
  storageKey: z
    .string()
    .min(1)
    .max(INGESTION_DOCUMENT_FIELD_LIMITS.storageKeyMaxLength),
  byteSize: z.number().int().min(0),
  isPrimary: z.boolean().nullish(),
  hidden: z.boolean().optional()
})

export type IngestionDocumentMetadata = z.infer<
  typeof ingestionDocumentMetadataSchema
>

export type PersistableDocumentMetadata = z.infer<
  typeof persistableDocumentMetadataSchema
>

export function parseIngestionDocumentMetadata(
  value: unknown
): IngestionDocumentMetadata | null {
  const parsed = ingestionDocumentMetadataSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function parsePersistableDocumentMetadata(
  value: unknown
): PersistableDocumentMetadata | null {
  const parsed = persistableDocumentMetadataSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
