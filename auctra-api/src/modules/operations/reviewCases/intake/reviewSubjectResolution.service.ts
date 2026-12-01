import { createHash } from 'node:crypto'
import type { IngestionRecord } from '../../../ingestion/contracts/v1/record'
import { listingIdentityFromRecord } from '../../../catalogue/catalogueMaterialization'
import {
  computePropertyFingerprint,
  type CandidatePropertyInput
} from '../../../catalogue/propertyFingerprint.service'

export function propertySubjectKey(propertyId: string): string {
  return `property:${propertyId}`
}

export function sourceIdentitySubjectKey(
  sourceId: string,
  record: IngestionRecord
): string | null {
  const identity = listingIdentityFromRecord(record)
  if (identity.sourceRecordId) {
    return `source:${sourceId}:sr:${identity.sourceRecordId}`
  }
  if (identity.fallbackIdentityHash) {
    return `source:${sourceId}:fp:${identity.fallbackIdentityHash}`
  }
  return null
}

export function fingerprintSubjectKey(fingerprint: string): string {
  return `fp:${fingerprint}`
}

export function propertyFingerprintFromRecord(
  record: IngestionRecord
): string | null {
  const property: CandidatePropertyInput = {
    propertyType: record.property.propertyType,
    address: {
      line1: record.property.address?.line1,
      city: record.property.address?.city,
      state: record.property.address?.state,
      postalCode: record.property.address?.postalCode,
      country: record.property.address?.country
    }
  }
  return computePropertyFingerprint(property)
}

export function resolvePrimarySubjectKey(input: {
  sourceId: string
  record: IngestionRecord
  linkedPropertyId?: string | null
}): string {
  if (input.linkedPropertyId) {
    return propertySubjectKey(input.linkedPropertyId)
  }

  const sourceKey = sourceIdentitySubjectKey(input.sourceId, input.record)
  if (sourceKey) {
    return sourceKey
  }

  const fingerprint = propertyFingerprintFromRecord(input.record)
  if (fingerprint) return fingerprintSubjectKey(fingerprint)
  const line = input.record.property.address?.line1 ?? ''
  const city = input.record.property.address?.city ?? ''
  return fingerprintSubjectKey(
    createHash('sha256')
      .update(`unkeyed|${input.sourceId}|${line}|${city}`, 'utf8')
      .digest('hex')
  )
}
