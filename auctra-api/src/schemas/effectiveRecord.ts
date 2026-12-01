import type { IngestionCandidateNormalizedData } from '../modules/ingestion/contracts/v1/normalizedData'
import type { IngestionRecord } from '../modules/ingestion/contracts/v1/record'
import type { AssetClassValue } from '../modules/ingestion/contracts/v1/common'
import { isPlainObject } from '../shared/objects'

export type EffectiveProperty = IngestionRecord['property']
export type EffectiveAuction = IngestionRecord['auction']

/** Merged candidate or catalogue fields used for review, diff, and approval. */
export type EffectiveRecord = {
  property?: EffectiveProperty
  auction?: EffectiveAuction
  assetClass?: AssetClassValue
  identity?: IngestionCandidateNormalizedData['identity']
  hashes?: IngestionCandidateNormalizedData['hashes']
  documents?: IngestionCandidateNormalizedData['documents']
  sourcePropertyId?: IngestionCandidateNormalizedData['sourcePropertyId']
}

export function emptyEffectiveRecord(): EffectiveRecord {
  return {}
}

function asAssetClass(value: unknown): AssetClassValue | undefined {
  if (value === 'PROPERTY' || value === 'VEHICLE' || value === 'MACHINERY') {
    return value
  }
  return undefined
}

export function asEffectiveRecord(value: unknown): EffectiveRecord {
  if (!isPlainObject(value)) {
    return emptyEffectiveRecord()
  }

  const record: EffectiveRecord = {}
  const assetClass = asAssetClass(value.assetClass)
  if (assetClass) {
    record.assetClass = assetClass
  }
  if (isPlainObject(value.property)) {
    record.property = value.property as EffectiveProperty
  }
  if (isPlainObject(value.auction)) {
    record.auction = value.auction as EffectiveAuction
  }
  if (isPlainObject(value.identity)) {
    record.identity = value.identity as EffectiveRecord['identity']
  }
  if (isPlainObject(value.hashes)) {
    record.hashes = value.hashes as EffectiveRecord['hashes']
  }
  if (Array.isArray(value.documents)) {
    record.documents = value.documents as EffectiveRecord['documents']
  }
  if (
    typeof value.sourcePropertyId === 'string' ||
    value.sourcePropertyId === null
  ) {
    record.sourcePropertyId =
      value.sourcePropertyId as EffectiveRecord['sourcePropertyId']
  }
  return record
}
