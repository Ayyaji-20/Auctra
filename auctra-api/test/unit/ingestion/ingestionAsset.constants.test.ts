import { describe, expect, it } from 'vitest'
import {
  INGESTION_ASSET_BYTE_LIMITS,
  INGESTION_ASSET_UPLOAD,
  buildIngestionAssetUploadExpiresAt,
  isAllowedIngestionAssetMimeType,
  maxBytesForIngestionAssetKind
} from '../../../src/modules/ingestion/ingestionAsset.constants'

describe('ingestionAsset.constants', () => {
  it('maxBytesForIngestionAssetKind returns configured byte limits', () => {
    expect(maxBytesForIngestionAssetKind('DOCUMENT')).toBe(
      INGESTION_ASSET_BYTE_LIMITS.documentMaxBytes
    )
    expect(maxBytesForIngestionAssetKind('PHOTO')).toBe(
      INGESTION_ASSET_BYTE_LIMITS.photoMaxBytes
    )
    expect(maxBytesForIngestionAssetKind('SOURCE_SNAPSHOT')).toBe(
      INGESTION_ASSET_BYTE_LIMITS.sourceSnapshotMaxBytes
    )
  })

  it('buildIngestionAssetUploadExpiresAt adds ttl seconds to now', () => {
    const nowMs = 1_700_000_000_000
    const expiresAt = buildIngestionAssetUploadExpiresAt(900, nowMs)

    expect(expiresAt.getTime()).toBe(
      nowMs + 900 * INGESTION_ASSET_UPLOAD.millisecondsPerSecond
    )
  })

  it('allows PDFs and document images for DOCUMENT uploads', () => {
    expect(isAllowedIngestionAssetMimeType('DOCUMENT', 'application/pdf')).toBe(
      true
    )
    expect(isAllowedIngestionAssetMimeType('DOCUMENT', 'image/jpeg')).toBe(true)
    expect(isAllowedIngestionAssetMimeType('DOCUMENT', 'image/png')).toBe(true)
    expect(isAllowedIngestionAssetMimeType('DOCUMENT', 'image/webp')).toBe(true)
    expect(isAllowedIngestionAssetMimeType('DOCUMENT', 'video/mp4')).toBe(false)

    expect(isAllowedIngestionAssetMimeType('PHOTO', 'image/jpeg')).toBe(true)
    expect(isAllowedIngestionAssetMimeType('PHOTO', 'application/pdf')).toBe(
      false
    )
  })
})
