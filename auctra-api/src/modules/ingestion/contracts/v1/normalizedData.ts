import { resolveAssetClass, type AssetClassValue } from './common'
import type { IngestionRecord } from './record'

export type IngestionCandidateNormalizedData = {
  identity: IngestionRecord['identity']
  hashes: IngestionRecord['hashes']
  assetClass: AssetClassValue
  property: IngestionRecord['property']
  auction: IngestionRecord['auction']
  documents: IngestionRecord['documents']
  sourceSnapshot?: IngestionRecord['sourceSnapshot']
  sourcePropertyId: IngestionRecord['sourcePropertyId']
}

export function buildNormalizedDataFromRecord(
  record: IngestionRecord
): IngestionCandidateNormalizedData {
  return {
    identity: record.identity,
    hashes: record.hashes,
    assetClass: resolveAssetClass(record.assetClass),
    property: record.property,
    auction: record.auction,
    documents: record.documents,
    sourceSnapshot: record.sourceSnapshot,
    sourcePropertyId: record.sourcePropertyId
  }
}
