import type { IngestionCandidate } from '@prisma/client'
import type { UnionConflict } from '../../../interfaces/reviewCase.interface'
import { ConflictError, UnprocessableEntityError } from '../../../http/errors'
import { mapValidationErrors } from '../../../lib/validationErrors'
import { validateRecord } from '../../ingestion/contracts/v1/record'
import type { IngestionRecord } from '../../ingestion/contracts/v1/record'
import { parseRawData } from '../../../schemas/candidateData'
import type { EffectiveRecord } from '../../../schemas/effectiveRecord'
import type { LoadedReviewCase } from './reviewCaseQuery.service'

export function assertOpenReviewCase(
  reviewCase: Pick<LoadedReviewCase, 'status' | 'version'>,
  expectedVersion: number
): void {
  if (reviewCase.status !== 'OPEN') {
    throw new ConflictError(
      'Review case cannot be decided in its current state',
      'REVIEW_CASE_DECISION_CONFLICT'
    )
  }

  if (reviewCase.version !== expectedVersion) {
    throw new ConflictError('Review case version conflict', 'VERSION_CONFLICT')
  }
}

type CandidateSelectionRecord = Pick<
  IngestionCandidate,
  'id' | 'observedAt' | 'queueDisposition'
>

function latestObservedCandidate<T extends CandidateSelectionRecord>(
  candidates: T[]
): T {
  return candidates.reduce((best, current) => {
    if (current.observedAt > best.observedAt) {
      return current
    }

    if (
      current.observedAt.getTime() === best.observedAt.getTime() &&
      current.id > best.id
    ) {
      return current
    }

    return best
  }, candidates[0]!)
}

export function selectPrimaryCandidate<T extends CandidateSelectionRecord>(
  candidates: T[]
): T {
  if (candidates.length === 0) {
    throw new UnprocessableEntityError(
      'Review case has no contributing candidates',
      'REVIEW_CASE_INVALID'
    )
  }

  const queued = candidates.filter(
    (candidate) => candidate.queueDisposition === 'QUEUE'
  )

  if (queued.length > 0) {
    return latestObservedCandidate(queued)
  }

  const visibleCandidates = candidates.filter(
    (candidate) => candidate.queueDisposition !== 'HIDDEN_DUPLICATE'
  )

  if (visibleCandidates.length > 0) {
    return latestObservedCandidate(visibleCandidates)
  }

  throw new UnprocessableEntityError(
    'Review case has no non-duplicate candidates',
    'REVIEW_CASE_INVALID'
  )
}

export function selectQueuedPrimaryCandidate<
  T extends CandidateSelectionRecord
>(candidates: T[]): T {
  const queued = candidates.filter(
    (candidate) => candidate.queueDisposition === 'QUEUE'
  )

  if (queued.length === 0) {
    throw new ConflictError(
      'Review case has no queued candidate available for this action',
      'REVIEW_CASE_NO_QUEUED_CANDIDATE'
    )
  }

  return latestObservedCandidate(queued)
}

export function assertConflictFreeUnion(conflicts: UnionConflict[]): void {
  const unresolved = conflicts.filter((c) => {
    if (
      c.path === 'photos' ||
      c.path === 'documents' ||
      c.path === 'sourcePropertyId' ||
      c.path === 'sourceRecordId' ||
      c.path === 'sourceUrl' ||
      c.path === 'recordKey' ||
      c.path.startsWith('sourceSnapshot.') ||
      c.path.startsWith('bankContact.') ||
      c.path.startsWith('hashes.')
    ) {
      return false
    }
    return true
  })

  if (unresolved.length > 0) {
    throw new UnprocessableEntityError(
      'Review case has unresolved field conflicts',
      'REVIEW_CASE_CONFLICTS_UNRESOLVED'
    )
  }
}

export function buildValidatedMergedRecord(
  rawData: unknown,
  mergedEffective: EffectiveRecord
): IngestionRecord {
  const parsed = parseRawData(rawData)
  if (!parsed) {
    throw new UnprocessableEntityError(
      'Primary candidate raw data is missing',
      'REVIEW_CASE_INVALID'
    )
  }

  const record: IngestionRecord = {
    ...parsed,
    property: mergedEffective.property ?? parsed.property,
    auction: mergedEffective.auction ?? parsed.auction
  }
  const validation = validateRecord(record)

  if (validation.status !== 'VALID') {
    throw new UnprocessableEntityError(
      'Merged review case data is invalid',
      'REVIEW_CASE_INVALID',
      mapValidationErrors(
        validation.errors.map((error) => ({
          fieldPath: error.path,
          code: error.code,
          message: error.message
        }))
      )
    )
  }

  return record
}
