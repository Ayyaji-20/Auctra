import type { ReviewActivityPageOut } from './reviewCaseActivity.interface'
import type {
  CandidateStatus,
  CatalogueActionIntent,
  ReviewCaseStatus,
  ReviewCaseType
} from '@prisma/client'
import type { EffectiveRecord } from '../schemas/effectiveRecord'
import type { ApprovalDocumentPreviewOut } from '../schemas/approvalDocuments'
import type {
  ExistingCatalogueOut,
  FieldDiffEntryOut,
  PossiblePropertyMatchOut
} from './candidate.interface'
import type { SafeValidationErrorOut } from './ingestionQuery.interface'

export type FieldProvenance = {
  candidateId: string
  sourceId: string
  sourceCode: string
  observedAt: string
}

export type UnionFieldEntry = {
  path: string
  value: unknown
  catalogueValue: unknown | null
  sources: FieldProvenance[]
  status:
    | 'agreed'
    | 'conflict'
    | 'selected'
    | 'missing'
    | 'catalogue_only'
    | 'enrichment'
    | 'ignored'
}

export type UnionConflict = {
  path: string
  options: Array<{ value: unknown; sources: FieldProvenance[] }>
}

export type ReviewCaseSummaryOut = {
  reviewCaseId: string
  reviewReference: string
  reviewSubjectKey: string
  caseType: ReviewCaseType
  status: ReviewCaseStatus
  catalogueActionIntent: CatalogueActionIntent
  canonicalPropertyId: string | null
  recrawlReset: boolean
  awaitingPublish: boolean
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
}

export type ReviewCaseContributionOut = {
  candidateId: string
  sourceId: string
  sourceCode: string
  sourceUrl: string
  version: number
  observedAt: string
  status: string
  queueDisposition: string
  resolution: string | null
  effective: EffectiveRecord
}

export type ReviewCaseDetailOut = {
  reviewCase: {
    id: string
    reviewReference: string
    reviewSubjectKey: string
    caseType: ReviewCaseType
    status: ReviewCaseStatus
    catalogueActionIntent: CatalogueActionIntent
    canonicalPropertyId: string | null
    recrawlReset: boolean
    awaitingPublish: boolean
    version: number
    openedAt: string
    closedAt: string | null
    fieldSelections: Record<string, unknown>
    hasPossibleDuplicate?: boolean
  }
  contributions: ReviewCaseContributionOut[]
  existingCatalogue: ExistingCatalogueOut
  fieldDiff: {
    assetClass: FieldDiffEntryOut[]
    property: FieldDiffEntryOut[]
    auction: FieldDiffEntryOut[]
  }
  proposedCatalogueDiff: {
    assetClass: FieldDiffEntryOut[]
    property: FieldDiffEntryOut[]
    auction: FieldDiffEntryOut[]
  }
  mergedDraft: EffectiveRecord
  conflicts: UnionConflict[]
  union: {
    fields: UnionFieldEntry[]
    conflicts: UnionConflict[]
  }
  validationErrors: SafeValidationErrorOut[]
  possibleMatches: PossiblePropertyMatchOut[]
  documents: ApprovalDocumentPreviewOut[]
  approval: {
    cycle: number
    submittedForApprovalAt: string | null
    approvalInProgress: boolean
    items: ReviewCaseApprovalStepOut[]
    feedback: ReviewCaseApprovalFeedbackOut | null
    /** Latest decision per subject in the current cycle (both messages after two sends back). */
    feedbackItems: ReviewCaseApprovalFeedbackOut[]
    /** Subjects currently sent back for changes; only these may be edited. */
    returnedSubjects: Array<'PROPERTY' | 'AUCTION'>
    /** Present when this round was resubmitted after being sent back. */
    resubmission: ReviewCaseResubmissionOut | null
    activity?: {
      property: ReviewActivityPageOut
      auction: ReviewActivityPageOut
    }
  }
}

export type ReviewCaseResubmissionOut = {
  cycle: number
  submittedAt: string
  submittedByName: string | null
  reasonNote: string | null
  /** What the approvers asked to change in the previous round. */
  previousFeedback: ReviewCaseApprovalFeedbackOut[]
}

export type ReviewCaseApprovalFeedbackOut = {
  kind: 'REQUEST_CHANGES' | 'REJECTED'
  reasonNote: string | null
  decidedByName: string | null
  decidedAt: string | null
  cycle: number
  groupName: string | null
  subjectKind?: 'PROPERTY' | 'AUCTION'
  affectedSubjects?: Array<'PROPERTY' | 'AUCTION'>
}

export type ReviewCaseApprovalStepOut = {
  id: string
  cycle: number
  level: number
  groupId: string
  name: string
  status: string
  decidedById: string | null
  decidedByName: string | null
  decidedAt: string | null
  reasonNote: string | null
}

export type ListReviewCasesFilters = {
  status?: ReviewCaseStatus
  caseType?: ReviewCaseType
  sourceId?: string
  inbox?: 'approval'
  actorGroupIds?: string[]
  isSuperAdmin?: boolean
  actorUserId?: string
  q?: string
  bankName?: string
  city?: string
  propertyType?: string
  hasBlockingIssues?: boolean
  hasWarnings?: boolean
  hasPossibleDuplicate?: boolean
  auctionWithinDays?: number
  view?: 'my-drafts' | 'submitted-for-approval'
  savedBy?: 'me'
  includeFacets?: boolean
  sort?: 'openedAt' | 'auctionStartsAt'
  primaryCandidateStatus?: CandidateStatus
  hasCanonicalProperty?: boolean
  hasRequestedChanges?: boolean
  /** Steward reject: no steps. Approval reject: at least one step. */
  hasApprovalSteps?: boolean
}

export type ReviewCaseListFacets = {
  cities: string[]
  banks: string[]
  /** Counts across OPEN cases by primarySourceCode (not page-scoped). */
  sourceCounts?: Array<{ code: string; count: number }>
}
