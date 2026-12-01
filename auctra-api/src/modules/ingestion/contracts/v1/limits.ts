import { INGESTION_ASSET_BYTE_LIMITS } from '../../ingestionAsset.constants'

export const V1_CONTRACT_VERSION = '1.0' as const

export const V1_LIMITS = {
  contractVersion: V1_CONTRACT_VERSION,
  maxBatchRecords: 100,
  maxBodyBytes: 1_048_576,
  ingestionAsset: {
    documentMaxBytes: INGESTION_ASSET_BYTE_LIMITS.documentMaxBytes,
    photoMaxBytes: INGESTION_ASSET_BYTE_LIMITS.photoMaxBytes,
    sourceSnapshotMaxBytes: INGESTION_ASSET_BYTE_LIMITS.sourceSnapshotMaxBytes
  }
} as const

export type V1Limits = typeof V1_LIMITS
