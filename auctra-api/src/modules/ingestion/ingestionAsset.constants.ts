import type { IngestionAssetKind } from '@prisma/client'

const MEBIBYTE = 1024 * 1024

export const INGESTION_ASSET_ENDPOINTS = {
  uploadUrl: 'ingestion:asset-upload-url',
  complete: 'ingestion:asset-complete',
  lookup: 'ingestion:asset-lookup'
} as const

export const INGESTION_ASSET_FIELD_LIMITS = {
  recordKeyMaxLength: 160,
  recordKeySlugMaxLength: 120,
  originalFilenameMaxLength: 500,
  mimeTypeMaxLength: 120,
  storageBucketMaxLength: 120,
  storageKeyMaxLength: 500,
  checksumSha256Length: 64,
  etagMaxLength: 128,
  lookupMaxFiles: 100
} as const

export const INGESTION_DOCUMENT_FIELD_LIMITS = {
  documentTypeMaxLength: 100,
  originalFilenameMaxLength:
    INGESTION_ASSET_FIELD_LIMITS.originalFilenameMaxLength,
  mimeTypeMaxLength: INGESTION_ASSET_FIELD_LIMITS.mimeTypeMaxLength,
  storageBucketMaxLength: INGESTION_ASSET_FIELD_LIMITS.storageBucketMaxLength,
  storageKeyMaxLength: INGESTION_ASSET_FIELD_LIMITS.storageKeyMaxLength
} as const

export const INGESTION_ASSET_BYTE_LIMITS = {
  documentMaxBytes: 25 * MEBIBYTE,
  photoMaxBytes: 10 * MEBIBYTE,
  sourceSnapshotMaxBytes: 2 * MEBIBYTE
} as const

export const INGESTION_ASSET_UPLOAD = {
  httpMethod: 'PUT',
  millisecondsPerSecond: 1000
} as const

export const INGESTION_ASSET_STORAGE = {
  rootPrefix: 'ingestion',
  pathSegments: {
    DOCUMENT: 'documents',
    PHOTO: 'photos',
    SOURCE_SNAPSHOT: 'snapshots'
  },
  unknownRecordKeySlug: 'unknown',
  defaultExtension: 'bin'
} as const

const DOCUMENT_MIME_TYPES = new Set([
  'application/pdf',
  'application/octet-stream',
  'image/jpeg',
  'image/png',
  'image/webp'
])

const PHOTO_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

const SOURCE_SNAPSHOT_MIME_TYPES = new Set(['application/json'])

const EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/json': 'json'
}

export function maxBytesForIngestionAssetKind(
  assetKind: IngestionAssetKind
): number {
  switch (assetKind) {
    case 'DOCUMENT':
      return INGESTION_ASSET_BYTE_LIMITS.documentMaxBytes
    case 'PHOTO':
      return INGESTION_ASSET_BYTE_LIMITS.photoMaxBytes
    case 'SOURCE_SNAPSHOT':
      return INGESTION_ASSET_BYTE_LIMITS.sourceSnapshotMaxBytes
  }
}

export function isAllowedIngestionAssetMimeType(
  assetKind: IngestionAssetKind,
  mimeType: string
): boolean {
  switch (assetKind) {
    case 'DOCUMENT':
      return DOCUMENT_MIME_TYPES.has(mimeType)
    case 'PHOTO':
      return PHOTO_MIME_TYPES.has(mimeType)
    case 'SOURCE_SNAPSHOT':
      return SOURCE_SNAPSHOT_MIME_TYPES.has(mimeType)
  }
}

export function ingestionAssetPathSegment(
  assetKind: IngestionAssetKind
): string {
  return INGESTION_ASSET_STORAGE.pathSegments[assetKind]
}

export function resolveIngestionAssetExtension(
  originalFilename: string,
  mimeType: string
): string {
  const dot = originalFilename.lastIndexOf('.')
  const fromName = dot >= 0 ? originalFilename.slice(dot + 1).toLowerCase() : ''
  if (fromName) {
    return fromName
  }

  return (
    EXTENSION_BY_MIME_TYPE[mimeType] ?? INGESTION_ASSET_STORAGE.defaultExtension
  )
}

export function buildIngestionAssetUploadExpiresAt(
  ttlSec: number,
  nowMs = Date.now()
): Date {
  return new Date(nowMs + ttlSec * INGESTION_ASSET_UPLOAD.millisecondsPerSecond)
}
