import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { LoadedReviewCase } from '../reviewCaseQuery.service'
import type { ReviewCasePairSubmitBody } from '../../../../schemas/reviewCasePairSubmit'
import { ConflictError } from '../../../../http/errors'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'
import { isPlainObject } from '../../../../shared/objects'
import { selectQueuedPrimaryCandidate } from '../reviewCaseRules'
import { approvalCycleIsInProgress } from '../reviewCaseEditGuard'
import { assertQueuedCandidateVersions } from './pairApprovalRules'

export function assertPairSubmissionContext(
  reviewCase: LoadedReviewCase,
  previous: ReviewCaseSubject[],
  input: ReviewCasePairSubmitBody
) {
  if (reviewCase.approvalCycle !== input.cycle)
    throw new ConflictError('Approval cycle changed', 'VERSION_CONFLICT')
  if (reviewCase.awaitingPublishAt || approvalCycleIsInProgress(reviewCase))
    throw new ConflictError(
      'Review case is already submitted',
      'REVIEW_CASE_APPROVAL_IN_PROGRESS'
    )
  const queued = assertQueuedCandidateVersions(
    reviewCase,
    input.candidateVersions
  )
  if (queued.some((item) => item.status !== 'DRAFT'))
    throw new ConflictError(
      'Review candidates are not ready for submission',
      'REVIEW_CASE_SUBMIT_CONFLICT'
    )
  for (const kind of ['property', 'auction'] as const) {
    const stored = previous.find(
      (item) => item.kind === (kind === 'property' ? 'PROPERTY' : 'AUCTION')
    )
    const expected = input.subjects[kind]
    if (!stored && expected.id === null) continue
    if (
      !stored ||
      stored.id !== expected.id ||
      stored.revision !== expected.revision ||
      stored.contentHash !== expected.contentHash
    )
      throw new ConflictError('Review subject changed', 'VERSION_CONFLICT')
    if (canonicalRequestHash(stored.snapshotData) !== stored.contentHash)
      throw new ConflictError(
        'Review subject snapshot is inconsistent',
        'REVIEW_CASE_SUBJECT_CONTENT_CONFLICT'
      )
    if (stored.status === 'REJECTED')
      throw new ConflictError(
        'A rejected subject requires separate resolution before submission',
        'REVIEW_CASE_REJECTED_SUBJECT'
      )
  }
  if (previous.length && previous.length !== 2)
    throw new ConflictError(
      'Both previous subjects are required',
      'REVIEW_CASE_SUBJECTS_NOT_INITIALIZED'
    )
}

export function submissionSubjectKey(
  reviewCase: LoadedReviewCase,
  kind: ReviewCaseSubject['kind'],
  snapshot: { data: Prisma.JsonValue },
  previous?: ReviewCaseSubject
) {
  const primary = selectQueuedPrimaryCandidate(reviewCase.candidates)
  const sourceId = primary.batch.crawlRun.sourceId
  if (kind === 'AUCTION') {
    const auctionId = isPlainObject(snapshot.data)
      ? snapshot.data.sourceAuctionId
      : null
    if (typeof auctionId === 'string' && auctionId.trim())
      return `source:${sourceId}:auction:${canonicalRequestHash(auctionId)}`
    return previous?.subjectKey.startsWith('manual:')
      ? previous.subjectKey
      : `manual:${randomUUID()}`
  }
  const recordId = isPlainObject(primary.rawData)
    ? primary.rawData.sourceRecordId
    : null
  return typeof recordId === 'string' && recordId.trim()
    ? `source:${sourceId}:property:${canonicalRequestHash(recordId)}`
    : `case:${reviewCase.id}:property`
}
