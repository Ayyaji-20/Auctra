import { BadRequestError } from '../../../http/errors'
import { deepMerge, isPlainObject, valuesEqual } from '../../../shared/objects'
import type { EffectiveRecord } from '../../../schemas/effectiveRecord'
import {
  asEffectiveRecord,
  emptyEffectiveRecord
} from '../../../schemas/effectiveRecord'
import type { IngestionRecord } from '../../ingestion/contracts/v1/record'
import type { CandidateCorrectedData } from '../../../schemas/candidateData'
import { CORRECTABLE_PATHS } from '../../catalogue/catalogueFields'

export type CorrectionFieldChange = {
  path: string
  before: unknown
  after: unknown
}

export function effectiveData(
  normalized: unknown,
  corrected: unknown
): EffectiveRecord {
  const base = asEffectiveRecord(normalized)
  const patch = asEffectiveRecord(corrected)
  return asEffectiveRecord(
    deepMerge(base as Record<string, unknown>, patch as Record<string, unknown>)
  )
}

export function normalizedBaseForCandidate(
  rawData: unknown,
  normalizedData: unknown
): EffectiveRecord {
  const normalized = asEffectiveRecord(normalizedData)
  if (normalized.property || normalized.auction || normalized.assetClass) {
    return normalized
  }

  if (!isPlainObject(rawData)) {
    return emptyEffectiveRecord()
  }

  const base = asEffectiveRecord(rawData)
  if (isPlainObject(rawData.property)) {
    base.property = rawData.property as EffectiveRecord['property']
  }
  if (isPlainObject(rawData.auction)) {
    base.auction = rawData.auction as EffectiveRecord['auction']
  }
  return base
}

export function buildRecordForRevalidation(
  rawData: unknown,
  normalizedData: unknown,
  correctedData: unknown
): IngestionRecord {
  if (!isPlainObject(rawData)) {
    throw new BadRequestError(
      'Candidate raw data is missing',
      'CANDIDATE_INVALID'
    )
  }

  const effective = effectiveData(
    normalizedBaseForCandidate(rawData, normalizedData),
    correctedData
  )
  return {
    ...rawData,
    property: effective.property ?? rawData.property,
    auction: effective.auction ?? rawData.auction,
    assetClass: effective.assetClass ?? rawData.assetClass
  } as IngestionRecord
}

export function valueAtPath(root: EffectiveRecord, path: string): unknown {
  const segments = path.split('.')
  let current: unknown = root
  for (const segment of segments) {
    if (!isPlainObject(current)) {
      return undefined
    }
    current = current[segment]
  }
  return current
}

export function computeCorrectionFieldDiff(
  beforeEffective: EffectiveRecord,
  afterEffective: EffectiveRecord
): CorrectionFieldChange[] {
  const changes: CorrectionFieldChange[] = []

  for (const path of CORRECTABLE_PATHS) {
    const before = valueAtPath(beforeEffective, path)
    const after = valueAtPath(afterEffective, path)
    if (!valuesEqual(before, after)) {
      changes.push({ path, before: before ?? null, after: after ?? null })
    }
  }

  return changes
}

export type { CandidateCorrectedData }
