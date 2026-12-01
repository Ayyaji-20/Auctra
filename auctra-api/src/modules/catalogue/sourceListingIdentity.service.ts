import type { SourceListing } from '@prisma/client'
import type { DbClient } from '../../infra/db'
import {
  findSourceListingByFallbackFingerprint,
  findSourceListingBySourceRecordId
} from '../../dao/sourceListing.dao'
import type { IngestionCandidateNormalizedData } from '../ingestion/contracts/v1/normalizedData'
import type { IngestionRecord } from '../ingestion/contracts/v1/record'

export type SourceListingIdentityParts = {
  sourceRecordId: string | null
  fallbackIdentityHash: string | null
}

export function sourceListingIdentityKey(
  parts: SourceListingIdentityParts
): string | null {
  if (parts.sourceRecordId) {
    return `sr:${parts.sourceRecordId}`
  }
  if (parts.fallbackIdentityHash) {
    return `fp:${parts.fallbackIdentityHash}`
  }
  return null
}

export function candidateIdentityKey(candidate: {
  sourceRecordId: string | null
  normalizedData: unknown
}): string | null {
  if (candidate.sourceRecordId) {
    return sourceListingIdentityKey({
      sourceRecordId: candidate.sourceRecordId,
      fallbackIdentityHash: null
    })
  }

  const normalized = candidate.normalizedData as
    IngestionCandidateNormalizedData | null | undefined

  if (
    normalized?.identity?.strategy === 'FINGERPRINT' &&
    normalized.identity.fallbackFingerprint
  ) {
    return sourceListingIdentityKey({
      sourceRecordId: null,
      fallbackIdentityHash: normalized.identity.fallbackFingerprint
    })
  }

  return null
}

export function ingestionRecordIdentityParts(
  record: IngestionRecord
): SourceListingIdentityParts {
  if (record.sourceRecordId) {
    return {
      sourceRecordId: record.sourceRecordId,
      fallbackIdentityHash: null
    }
  }

  if (
    record.identity.strategy === 'FINGERPRINT' &&
    record.identity.fallbackFingerprint
  ) {
    return {
      sourceRecordId: null,
      fallbackIdentityHash: record.identity.fallbackFingerprint
    }
  }

  return { sourceRecordId: null, fallbackIdentityHash: null }
}

/** Resolves an existing catalog listing by sourceRecordId or fallback fingerprint. */
export async function resolveSourceListingByIdentity(
  db: DbClient,
  sourceId: string,
  record: IngestionRecord
): Promise<SourceListing | null> {
  const identity = ingestionRecordIdentityParts(record)
  if (identity.sourceRecordId) {
    return findSourceListingBySourceRecordId(
      db,
      sourceId,
      identity.sourceRecordId
    )
  }

  if (identity.fallbackIdentityHash) {
    return findSourceListingByFallbackFingerprint(
      db,
      sourceId,
      identity.fallbackIdentityHash
    )
  }

  return null
}
