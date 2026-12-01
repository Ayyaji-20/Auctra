import type { Prisma } from '@prisma/client'
import type { IngestionRecord } from '../modules/ingestion/contracts/v1/record'
import type { IngestionCandidateNormalizedData } from '../modules/ingestion/contracts/v1/normalizedData'
import { ingestionRecordSchema } from '../modules/ingestion/contracts/v1/record'
import type { CandidateCorrectionPatch } from './candidateCorrection'
import { isPlainObject } from '../shared/objects'

export type { EffectiveRecord } from './effectiveRecord'
export type { IngestionCandidateNormalizedData as CandidateNormalizedData }

export type CandidateCorrectedData = CandidateCorrectionPatch

export type SanitizedCandidateDocuments = {
  count: number
  types: string[]
}

export type SanitizedNormalizedOut = Omit<
  IngestionCandidateNormalizedData,
  'documents'
> & {
  documents?: SanitizedCandidateDocuments
}

export function parseNormalizedData(
  json: Prisma.JsonValue
): IngestionCandidateNormalizedData | null {
  if (!isPlainObject(json)) {
    return null
  }
  return json as IngestionCandidateNormalizedData
}

export function parseCorrectedData(
  json: Prisma.JsonValue
): CandidateCorrectedData | null {
  if (!isPlainObject(json)) {
    return null
  }
  return json as CandidateCorrectedData
}

export function parseRawData(json: unknown): IngestionRecord | null {
  if (json === null || json === undefined) {
    return null
  }
  const parsed = ingestionRecordSchema.safeParse(json)
  return parsed.success ? parsed.data : null
}
