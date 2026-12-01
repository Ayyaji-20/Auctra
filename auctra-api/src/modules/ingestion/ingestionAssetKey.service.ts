import type { IngestionAssetKind } from '@prisma/client'
import {
  INGESTION_ASSET_FIELD_LIMITS,
  INGESTION_ASSET_STORAGE,
  ingestionAssetPathSegment,
  resolveIngestionAssetExtension
} from './ingestionAsset.constants'
import { normalizeIngestionAssetEtag } from './ingestionAssetEtag'

export function slugIngestionRecordKey(recordKey: string): string {
  const slug = recordKey
    .trim()
    .replace(/:/g, '__')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')

  if (!slug) {
    return INGESTION_ASSET_STORAGE.unknownRecordKeySlug
  }

  return slug.length > INGESTION_ASSET_FIELD_LIMITS.recordKeySlugMaxLength
    ? slug.slice(0, INGESTION_ASSET_FIELD_LIMITS.recordKeySlugMaxLength)
    : slug
}

const MAX_FILENAME_LENGTH = 200

type StorageKeyInput = {
  sourceCode: string
  recordKey: string
  assetKind: IngestionAssetKind
  originalFilename: string
  mimeType: string
  etag?: string | null
}

function sanitizedBasename(originalFilename: string): string {
  const basename = originalFilename.trim().split(/[/\\]/).pop() ?? ''
  return basename.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '')
}

function truncateFilename(filename: string): string {
  return filename.length > MAX_FILENAME_LENGTH
    ? filename.slice(0, MAX_FILENAME_LENGTH)
    : filename
}

export function sanitizeIngestionAssetFilename(
  originalFilename: string,
  assetKind: IngestionAssetKind,
  mimeType: string
): string {
  const sanitized = sanitizedBasename(originalFilename)

  if (!sanitized) {
    if (assetKind === 'SOURCE_SNAPSHOT') {
      return 'source-snapshot.json'
    }
    const extension = resolveIngestionAssetExtension('', mimeType)
    return `asset.${extension}`
  }

  if (sanitized.includes('.')) {
    return truncateFilename(sanitized)
  }
  const extension = resolveIngestionAssetExtension(sanitized, mimeType)
  return truncateFilename(`${sanitized}.${extension}`)
}

function etagStorageToken(etag: string | null | undefined): string | null {
  const normalized = normalizeIngestionAssetEtag(etag)
  if (!normalized) {
    return null
  }
  const token = normalized.replace(/[^A-Za-z0-9]+/g, '').slice(0, 16)
  return token.length > 0 ? token : null
}

/** Keeps the display filename and adds the etag so two same-named files do not share an object. */
function withEtagToken(filename: string, etag?: string | null): string {
  const token = etagStorageToken(etag)
  if (!token) {
    return filename
  }
  const dot = filename.lastIndexOf('.')
  if (dot <= 0) {
    return `${filename}.${token}`
  }
  return `${filename.slice(0, dot)}.${token}${filename.slice(dot)}`
}

function storageKeyFor(input: StorageKeyInput, filename: string): string {
  const sourceCode = input.sourceCode.trim().toLowerCase()
  const recordKeySlug = slugIngestionRecordKey(input.recordKey)
  const pathSegment = ingestionAssetPathSegment(input.assetKind)
  const key = `${INGESTION_ASSET_STORAGE.rootPrefix}/${sourceCode}/${recordKeySlug}/${pathSegment}/${withEtagToken(filename, input.etag)}`

  if (key.length > INGESTION_ASSET_FIELD_LIMITS.storageKeyMaxLength) {
    throw new Error('Ingestion asset storage key exceeds maximum length')
  }
  return key
}

export function buildIngestionAssetStorageKey(input: StorageKeyInput): string {
  return storageKeyFor(
    input,
    sanitizeIngestionAssetFilename(
      input.originalFilename,
      input.assetKind,
      input.mimeType
    )
  )
}

/**
 * Files named without a dot used to get their last character as the extension
 * (`report` → `report.t`). Those objects keep their key, so lookups also try it.
 * Null when the name has a dot: both rules give the same key.
 */
export function legacyIngestionAssetStorageKey(
  input: StorageKeyInput
): string | null {
  const sanitized = sanitizedBasename(input.originalFilename)
  if (!sanitized || sanitized.includes('.')) {
    return null
  }
  const legacyName = `${sanitized}.${sanitized.slice(-1).toLowerCase()}`
  return storageKeyFor(input, truncateFilename(legacyName))
}
