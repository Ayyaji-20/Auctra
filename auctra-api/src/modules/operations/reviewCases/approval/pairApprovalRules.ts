import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'

import type { ReviewCasePairApprovalBody } from '../../../../schemas/reviewCasePairApproval'
import {
  ConflictError,
  UnprocessableEntityError
} from '../../../../http/errors'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'
import type { LoadedReviewCase } from '../reviewCaseQuery.service'
import { assertWorkspaceSubject } from './workspaceCorrections'
import type { currentReviewSubjectSnapshots } from './reviewSubjectSnapshots'
import {
  effectiveData,
  normalizedBaseForCandidate
} from '../../candidates/candidateEffectiveData'
import { selectQueuedPrimaryCandidate } from '../reviewCaseRules'

/** The queued candidates, checked against the versions the client saw. */
export function assertQueuedCandidateVersions(
  reviewCase: LoadedReviewCase,
  candidateVersions: Array<{ candidateId: string; version: number }>
) {
  const queued = reviewCase.candidates.filter(
    (item) => item.queueDisposition === 'QUEUE'
  )
  if (
    !queued.length ||
    queued.length !== candidateVersions.length ||
    queued.some(
      (candidate) =>
        !candidateVersions.some(
          (item) =>
            item.candidateId === candidate.id &&
            item.version === candidate.version
        )
    )
  )
    throw new ConflictError('Review candidates changed', 'VERSION_CONFLICT')
  return queued
}

export function assertPairCandidates(
  reviewCase: LoadedReviewCase,
  input: ReviewCasePairApprovalBody,
  options: { allowAdditionalAuctions?: boolean; returnedRound?: boolean } = {}
) {
  const queued = assertQueuedCandidateVersions(
    reviewCase,
    input.candidateVersions
  )
  if (
    options.returnedRound
      ? reviewCase.submittedForApprovalAt ||
        queued.some((item) => item.status !== 'DRAFT')
      : !reviewCase.submittedForApprovalAt ||
        queued.some((item) => item.status !== 'PENDING_APPROVAL')
  )
    throw new ConflictError(
      'Review case is not awaiting approval',
      'REVIEW_CASE_STEP_NOT_PENDING'
    )
  if (!options.allowAdditionalAuctions) assertSingleQueuedAuction(reviewCase)
}

export function assertSingleQueuedAuction(reviewCase: LoadedReviewCase) {
  const queued = reviewCase.candidates.filter(
    (item) => item.queueDisposition === 'QUEUE'
  )
  const primary = selectQueuedPrimaryCandidate(queued)
  if (
    queued.some(
      (candidate) =>
        candidate.id !== primary.id &&
        effectiveData(
          normalizedBaseForCandidate(
            candidate.rawData,
            candidate.normalizedData
          ),
          candidate.correctedData
        ).auction
    )
  ) {
    throw new UnprocessableEntityError(
      'Additional auction observations must be separated before approving this pair',
      'REVIEW_CASE_MULTIPLE_AUCTIONS'
    )
  }
}

export function assertPairSubjects(
  subjects: ReviewCaseSubject[],
  input: ReviewCasePairApprovalBody,
  snapshots: Awaited<ReturnType<typeof currentReviewSubjectSnapshots>>,
  options: {
    currentKinds?: Array<'property' | 'auction'>
    requireData?: boolean
    approvedSubjectIds?: string[]
    allowReturned?: boolean
  } = {}
) {
  for (const kind of ['property', 'auction'] as const) {
    const subject = subjects.find(
      (item) => item.kind === (kind === 'property' ? 'PROPERTY' : 'AUCTION')
    )
    if (!subject)
      throw new ConflictError(
        'Review subjects are not initialized',
        'REVIEW_CASE_SUBJECTS_NOT_INITIALIZED'
      )
    const expected = input.subjects[kind]
    assertWorkspaceSubject(
      subject,
      {
        subjectId: expected.id,
        subjectRevision: expected.revision
      },
      {
        allowApproved: options.approvedSubjectIds?.includes(subject.id),
        allowReturned: options.allowReturned
      }
    )
    if (
      expected.contentHash !== subject.contentHash ||
      ((options.currentKinds ?? ['property', 'auction']).includes(kind) &&
        canonicalRequestHash(snapshots[kind]) !== subject.contentHash)
    )
      throw new ConflictError(
        'Reviewed content changed',
        'REVIEW_CASE_SUBJECT_CONTENT_CONFLICT'
      )
    if (options.requireData !== false && !snapshots[kind].data)
      throw new ConflictError(
        'Both property and auction are required',
        'REVIEW_CASE_PAIR_INCOMPLETE'
      )
  }
}
