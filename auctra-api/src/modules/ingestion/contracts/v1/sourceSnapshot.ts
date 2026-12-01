import { z } from 'zod'
import { sha256HexSchema } from './common'
import { INGESTION_ASSET_FIELD_LIMITS } from '../../ingestionAsset.constants'

export const persistableSourceSnapshotSchema = z.object({
  originalFilename: z
    .string()
    .min(1)
    .max(INGESTION_ASSET_FIELD_LIMITS.originalFilenameMaxLength),
  mimeType: z
    .string()
    .min(1)
    .max(INGESTION_ASSET_FIELD_LIMITS.mimeTypeMaxLength),
  checksumSha256: sha256HexSchema,
  storageBucket: z
    .string()
    .min(1)
    .max(INGESTION_ASSET_FIELD_LIMITS.storageBucketMaxLength),
  storageKey: z
    .string()
    .min(1)
    .max(INGESTION_ASSET_FIELD_LIMITS.storageKeyMaxLength),
  byteSize: z.number().int().min(0)
})

export type PersistableSourceSnapshot = z.infer<
  typeof persistableSourceSnapshotSchema
>

export function parsePersistableSourceSnapshot(
  value: unknown
): PersistableSourceSnapshot | null {
  const parsed = persistableSourceSnapshotSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
