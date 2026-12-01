import type {
  CandidateStatus,
  CatalogueActionIntent,
  ReviewCaseStatus,
  ReviewCaseType
} from '@prisma/client'
import type { ReviewCaseSummaryOut } from '../../../../interfaces/reviewCase.interface'
import { reviewCaseSummaryFilterFlags } from '../reviewCaseSummary'

export type ReviewCaseSearchDocument = {
  reviewCaseId: string
  reviewReference: string
  reviewSubjectKey: string
  status: ReviewCaseStatus
  caseType: ReviewCaseType
  catalogueActionIntent: CatalogueActionIntent
  canonicalPropertyId: string | null
  recrawlReset: boolean
  awaitingPublish?: boolean
  version: number
  openedAt: string
  contributionCount: number
  queuedContributionCount: number
  hasConflicts: boolean
  primarySourceCode: string | null
  primaryObservedAt: string | null
  propertyTitle: string | null
  propertyType: string | null
  city: string | null
  state: string | null
  addressLine: string | null
  bankName: string | null
  auctionStartsAt: string | null
  auctionEndsAt: string | null
  reservePrice: string | null
  currency: string | null
  sourceRecordId: string | null
  blockingCount: number
  warningCount: number
  hasPossibleDuplicate: boolean
  primaryCandidateStatus: CandidateStatus | null
  hasRequestedChanges: boolean
  overallApproval?: { completed: number; total: number }
  hasCanonicalProperty: boolean
  hasApprovalSteps: boolean
  hasWarnings: boolean
  hasBlockingIssues: boolean
  sourceId: string | null
  identityFingerprint: string
  pendingGroupIds: string[]
  lastCorrectedByUserId: string | null
  searchText: string
}

function isBlockingCode(code: string): boolean {
  const upper = code.toUpperCase()
  return upper.includes('MISSING') || upper.includes('REQUIRED')
}

export function buildReviewCaseSearchDocument(
  summary: ReviewCaseSummaryOut,
  extras: {
    sourceId: string | null
    identityFingerprint: string
    pendingGroupIds: string[]
    lastCorrectedByUserId: string | null
    validationCodes: string[]
    approvalStepCount: number
  }
): ReviewCaseSearchDocument {
  const flags = reviewCaseSummaryFilterFlags(summary, extras.approvalStepCount)
  const hasBlockingIssues =
    summary.blockingCount > 0 || extras.validationCodes.some(isBlockingCode)
  const hasWarnings =
    summary.warningCount > 0 ||
    (extras.validationCodes.length > 0 &&
      extras.validationCodes.some((code) => !isBlockingCode(code)))

  const searchText = [
    summary.reviewReference,
    summary.reviewSubjectKey,
    summary.propertyTitle,
    summary.addressLine,
    summary.city,
    summary.bankName,
    summary.sourceRecordId,
    summary.reviewCaseId
  ]
    .filter(Boolean)
    .join(' ')

  return {
    reviewCaseId: summary.reviewCaseId,
    reviewReference: summary.reviewReference,
    reviewSubjectKey: summary.reviewSubjectKey,
    status: summary.status,
    caseType: summary.caseType,
    catalogueActionIntent: summary.catalogueActionIntent,
    canonicalPropertyId: summary.canonicalPropertyId,
    recrawlReset: summary.recrawlReset,
    awaitingPublish: summary.awaitingPublish,
    version: summary.version,
    openedAt: summary.openedAt,
    contributionCount: summary.contributionCount,
    queuedContributionCount: summary.queuedContributionCount,
    hasConflicts: summary.hasConflicts,
    primarySourceCode: summary.primarySourceCode,
    primaryObservedAt: summary.primaryObservedAt,
    propertyTitle: summary.propertyTitle,
    propertyType: summary.propertyType,
    city: summary.city ?? null,
    state: summary.state,
    addressLine: summary.addressLine,
    bankName: summary.bankName,
    auctionStartsAt: summary.auctionStartsAt,
    auctionEndsAt: summary.auctionEndsAt,
    reservePrice: summary.reservePrice,
    currency: summary.currency,
    sourceRecordId: summary.sourceRecordId,
    blockingCount: summary.blockingCount,
    warningCount: summary.warningCount,
    hasPossibleDuplicate: summary.hasPossibleDuplicate,
    primaryCandidateStatus: summary.primaryCandidateStatus,
    hasRequestedChanges: summary.hasRequestedChanges,
    ...(summary.overallApproval
      ? { overallApproval: summary.overallApproval }
      : {}),
    hasCanonicalProperty: flags.hasCanonicalProperty,
    hasApprovalSteps: flags.hasApprovalSteps,
    hasWarnings,
    hasBlockingIssues,
    sourceId: extras.sourceId,
    identityFingerprint: extras.identityFingerprint,
    pendingGroupIds: extras.pendingGroupIds,
    lastCorrectedByUserId: extras.lastCorrectedByUserId,
    searchText
  }
}

export function reviewCaseSummaryFromSearchDocument(
  document: ReviewCaseSearchDocument
): ReviewCaseSummaryOut {
  const summary: ReviewCaseSummaryOut = {
    reviewCaseId: document.reviewCaseId,
    reviewReference: document.reviewReference,
    reviewSubjectKey: document.reviewSubjectKey,
    caseType: document.caseType,
    status: document.status,
    catalogueActionIntent: document.catalogueActionIntent,
    canonicalPropertyId: document.canonicalPropertyId,
    recrawlReset: document.recrawlReset,
    awaitingPublish: document.awaitingPublish ?? false,
    version: document.version,
    openedAt: document.openedAt,
    contributionCount: document.contributionCount,
    queuedContributionCount: document.queuedContributionCount,
    hasConflicts: document.hasConflicts,
    primarySourceCode: document.primarySourceCode,
    primaryObservedAt: document.primaryObservedAt,
    propertyTitle: document.propertyTitle,
    propertyType: document.propertyType,
    city: document.city,
    state: document.state,
    addressLine: document.addressLine,
    bankName: document.bankName,
    auctionStartsAt: document.auctionStartsAt,
    auctionEndsAt: document.auctionEndsAt,
    reservePrice: document.reservePrice,
    currency: document.currency,
    sourceRecordId: document.sourceRecordId,
    blockingCount: document.blockingCount,
    warningCount: document.warningCount,
    hasPossibleDuplicate: document.hasPossibleDuplicate,
    primaryCandidateStatus: document.primaryCandidateStatus,
    hasRequestedChanges: document.hasRequestedChanges
  }
  if (document.overallApproval) {
    summary.overallApproval = document.overallApproval
  }
  return summary
}
