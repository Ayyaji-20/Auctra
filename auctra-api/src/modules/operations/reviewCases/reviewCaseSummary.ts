import type { findManyReviewCases } from '../../../dao/reviewCase.dao'
import type { ReviewCaseSummaryOut } from '../../../interfaces/reviewCase.interface'
import type { EffectiveRecord } from '../../../schemas/effectiveRecord'
import { isPlainObject } from '../../../shared/objects'
import { approvalProgress } from '../catalogue/catalogueVisibility'
import {
  effectiveData,
  normalizedBaseForCandidate
} from '../candidates/candidateEffectiveData'
import { collectMaterializationIssues } from '../../catalogue/catalogueCompleteness'
import type { IngestionRecord } from '../../ingestion/contracts/v1/record'
import { buildReviewCaseUnionState } from './reviewCaseViewModel.service'
import { hasUnresolvedUnionConflicts } from './candidateUnion'
import { selectPrimaryCandidate } from './reviewCaseRules'
import { formatReviewReference } from '../../../lib/reviewReference'
export type ReviewCaseListRow = Awaited<
  ReturnType<typeof findManyReviewCases>
>[number]

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function moneyAmount(value: unknown): string | null {
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value)
  }
  if (
    isPlainObject(value) &&
    (typeof value.amount === 'string' || typeof value.amount === 'number')
  ) {
    return String(value.amount)
  }
  return null
}

function isBlockingValidationCode(code: string): boolean {
  const upper = code.toUpperCase()
  return upper.includes('MISSING') || upper.includes('REQUIRED')
}

export function summarizeReviewCase(
  reviewCase: ReviewCaseListRow,
  catalogueContext: { catalogueEffective: EffectiveRecord | null } | null,
  hasPossibleDuplicate: boolean
): ReviewCaseSummaryOut {
  const queued = reviewCase.candidates.filter(
    (candidate) => candidate.queueDisposition === 'QUEUE'
  )

  const eligiblePrimaryCandidates = reviewCase.candidates.filter(
    (candidate) => candidate.queueDisposition !== 'HIDDEN_DUPLICATE'
  )

  const primary =
    eligiblePrimaryCandidates.length > 0
      ? selectPrimaryCandidate(eligiblePrimaryCandidates)
      : null
  const catalogueEffective = catalogueContext?.catalogueEffective ?? null
  const { union, mergedDraft } = buildReviewCaseUnionState(
    {
      fieldSelections: reviewCase.fieldSelections,
      candidates: reviewCase.candidates
    },
    catalogueEffective
  )
  const hasConflicts = hasUnresolvedUnionConflicts(union.conflicts)

  const effective = primary
    ? effectiveData(
        normalizedBaseForCandidate(primary.rawData, primary.normalizedData),
        primary.correctedData
      )
    : null
  const property =
    (isPlainObject(mergedDraft.property) ? mergedDraft.property : null) ??
    (effective != null && isPlainObject(effective.property)
      ? effective.property
      : null)
  const address =
    property != null && isPlainObject(property.address)
      ? property.address
      : null
  const auction =
    (isPlainObject(mergedDraft.auction) ? mergedDraft.auction : null) ??
    (effective != null && isPlainObject(effective.auction)
      ? effective.auction
      : null)
  const reserve =
    auction != null && isPlainObject(auction.reservePrice)
      ? auction.reservePrice
      : null

  const draftRecord = {
    property: (mergedDraft.property ??
      property ??
      {}) as IngestionRecord['property'],
    auction: (mergedDraft.auction ??
      auction ??
      {}) as IngestionRecord['auction']
  } as IngestionRecord
  const materializationIssues = collectMaterializationIssues(draftRecord)
  const materializationPaths = new Set(
    materializationIssues.map((issue) => issue.path)
  )

  const candidateValidationErrors = reviewCase.candidates.flatMap(
    (candidate) => candidate.validationErrors
  )
  const additionalBlockingCount = candidateValidationErrors.filter(
    (error) =>
      !materializationPaths.has(error.fieldPath) &&
      isBlockingValidationCode(error.code)
  ).length
  const blockingCount = materializationIssues.length + additionalBlockingCount
  const warningCount = candidateValidationErrors.filter(
    (error) => !isBlockingValidationCode(error.code)
  ).length

  const raw = primary && isPlainObject(primary.rawData) ? primary.rawData : null
  const progress = approvalProgress(
    reviewCase.approvalSteps.map((step) => ({
      cycle: step.cycle,
      level: step.level,
      status: step.status
    }))
  )

  return {
    reviewCaseId: reviewCase.id,
    reviewReference: formatReviewReference(reviewCase.referenceNumber),
    reviewSubjectKey: reviewCase.reviewSubjectKey,
    caseType: reviewCase.caseType,
    status: reviewCase.status,
    catalogueActionIntent: reviewCase.catalogueActionIntent,
    canonicalPropertyId: reviewCase.canonicalPropertyId,
    recrawlReset: reviewCase.recrawlReset,
    awaitingPublish: reviewCase.awaitingPublishAt !== null,
    version: reviewCase.version,
    openedAt: reviewCase.openedAt.toISOString(),
    contributionCount: reviewCase.candidates.length,
    queuedContributionCount: queued.length,
    hasConflicts,
    primarySourceCode: primary?.batch.crawlRun.source.code ?? null,
    primaryObservedAt: primary?.observedAt.toISOString() ?? null,
    propertyTitle: textOrNull(property?.title),
    propertyType: textOrNull(property?.propertyType),
    city: textOrNull(address?.city),
    state: textOrNull(address?.state),
    addressLine: textOrNull(address?.line1),
    bankName: textOrNull(auction?.bankName),
    auctionStartsAt: textOrNull(auction?.auctionStartsAt),
    auctionEndsAt: textOrNull(auction?.auctionEndsAt),
    reservePrice: moneyAmount(auction?.reservePrice),
    currency: textOrNull(reserve?.currency),
    sourceRecordId: textOrNull(raw?.sourceRecordId),
    blockingCount,
    warningCount,
    hasPossibleDuplicate,
    primaryCandidateStatus: primary?.status ?? null,
    hasRequestedChanges: reviewCase.approvalSteps.some(
      (step) => step.status === 'CANCELLED'
    ),
    ...(progress.total > 0 ? { overallApproval: progress } : {})
  }
}

export function reviewCaseSummaryFilterFlags(
  summary: ReviewCaseSummaryOut,
  approvalStepCount: number
) {
  return {
    hasCanonicalProperty: summary.canonicalPropertyId != null,
    hasRequestedChanges: summary.hasRequestedChanges,
    hasApprovalSteps: approvalStepCount > 0
  }
}
