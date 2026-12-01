import type { ReviewActivityPage } from "@/lib/api/types/activity";
export type PropertyStatus = "DRAFT" | "ACTIVE" | "ARCHIVED";

export type AuctionStatus =
  "DRAFT" | "SCHEDULED" | "OPEN" | "CLOSED" | "CANCELLED";

export type ReviewCaseStatus = "OPEN" | "APPROVED" | "REJECTED" | "SUPERSEDED";

export type ReviewCaseType =
  "CREATE" | "UPDATE" | "REACTIVATION" | "CROSS_SOURCE_ENRICHMENT";

export type CatalogueActionIntent = "CREATE" | "UPDATE" | "NO_CHANGE";

export type CandidateStatus =
  | "VALID"
  | "INVALID"
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "REJECTED"
  | "DUPLICATE";

export type SourceMetadata = {
  sourceId: string;
  sourceCode: string;
  sourceUrl: string;
  observedAt: string;
  crawlRunId?: string;
  recordKey?: string;
};

export type Property = {
  id: string;
  publicId: string;
  title: string;
  addressLine: string;
  city: string;
  stateCode: string;
  propertyType: string;
  assetClass: string;
  status: PropertyStatus;
  version: number;
  source: Pick<SourceMetadata, "sourceId" | "sourceCode">;
};

export type Auction = {
  id: string;
  propertyId: string;
  propertyTitle: string;
  reservePrice: string;
  currency: string;
  startsAt: string | null;
  endsAt: string | null;
  status: AuctionStatus;
};

export type CatalogueApprovalProgress = {
  completed: number;
  total: number;
};

/** Exact GET /operations/reviewCases list item (ReviewCaseSummaryOut). */
export type ReviewCaseSummary = {
  reviewCaseId: string;
  /** Permanent Auctra-issued reference, e.g. "REV-000123". Optional during staged rollout. */
  reviewReference?: string;
  reviewSubjectKey: string;
  caseType: ReviewCaseType;
  status: ReviewCaseStatus;
  catalogueActionIntent: CatalogueActionIntent;
  canonicalPropertyId: string | null;
  version: number;
  openedAt: string;
  contributionCount: number;
  queuedContributionCount: number;
  hasConflicts: boolean;
  recrawlReset?: boolean;
  awaitingPublish?: boolean;
  primarySourceCode: string | null;
  primaryObservedAt: string | null;
  propertyTitle?: string;
  propertyType?: string;
  city?: string;
  /** Present when the list payload includes it; never invent from street address. */
  state?: string;
  addressLine?: string;
  bankName?: string;
  auctionStartsAt?: string | null;
  auctionEndsAt?: string | null;
  reservePrice?: string;
  currency?: string;
  sourceRecordId?: string | null;
  blockingCount?: number;
  warningCount?: number;
  hasPossibleDuplicate?: boolean;
  primaryCandidateStatus?: CandidateStatus | null;
  hasRequestedChanges?: boolean;
  /** Present when the latest approval cycle has steps; omit when none. */
  overallApproval?: CatalogueApprovalProgress;
};

export type ReviewCaseListFacets = {
  cities: string[];
  banks: string[];
  sourceCounts?: Array<{ code: string; count: number }>;
};

export type ReviewQueueSort = "" | "auctionStartsAt" | "openedAt";

export type ReviewQueueChecksFilter =
  "" | "blocking" | "warnings" | "duplicate" | "clean" | "update" | "new";

export type ReviewQueueItem = ReviewCaseSummary;

export type ReviewInbox = "approval";

export type ReviewCaseListQuery = {
  status?: ReviewCaseStatus;
  caseType?: ReviewCaseType;
  sourceId?: string;
  sourceCode?: string;
  inbox?: ReviewInbox;
  view?: ReviewQueueView;
  q?: string;
  bankName?: string;
  city?: string;
  propertyType?: string;
  checks?: ReviewQueueChecksFilter;
  hasBlockingIssues?: boolean;
  hasWarnings?: boolean;
  hasPossibleDuplicate?: boolean;
  auctionWithinDays?: number;
  includeFacets?: boolean;
  sort?: ReviewQueueSort;
  cursor?: string;
  limit?: string;
  primaryCandidateStatus?: CandidateStatus;
  hasCanonicalProperty?: boolean;
  hasRequestedChanges?: boolean;
  hasApprovalSteps?: boolean;
};

export type ReviewQueueView =
  | "my-drafts"
  | "needs-correction"
  | "missing-from-source"
  | "submitted-for-approval";

export type OperationsCandidateDetail = {
  candidate: {
    id: string;
    version: number;
    documents: ApprovalDocumentPreview[];
  };
};

export type ReviewDecision = "APPROVE" | "REJECT" | "REQUEST_CHANGES";

export type ReviewDecisionReasonCode =
  | "DATA_REVIEWED"
  | "DUPLICATE_REJECTED"
  | "INVALID_DATA"
  | "OPERATOR_DECISION"
  | "OTHER";

export type DocumentSourceReference = {
  subjectScope: "PROPERTY" | "AUCTION";
  sourceDocumentId: string;
  sourceUrl: string;
  sourceAuctionId?: string;
};

export type ApprovalDocumentPreview = {
  sourceReferences?: DocumentSourceReference[] | null;
  checksumSha256?: string;
  documentType?: string;
  originalFilename?: string;
  mimeType?: string;
  byteSize?: string;
  defaultIsPublic?: boolean;
  sourceOrigin?: "SCRAPED" | "ADMIN";
  sourceLabel?: string;
  url?: string | null;
  fileName?: string;
  kind?: string;
};

export type PossiblePropertyMatch = {
  propertyId: string;
  publicId?: string;
  propertyReference?: string;
  reviewCaseId?: string;
  reviewReference?: string;
  title?: string;
  bankName?: string;
  auctionStartsAt?: string;
  auctionStatus?: string;
  addressSummary?: string;
  matchType?: string;
  kind?: "PROPERTY" | "REVIEW_CASE";
};

export type ReviewCaseApprovalFeedback = {
  kind: "REQUEST_CHANGES" | "REJECTED";
  reasonNote: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  cycle: number;
  groupName: string | null;
  subjectKind?: "PROPERTY" | "AUCTION";
  affectedSubjects?: Array<"PROPERTY" | "AUCTION">;
};

export type ReviewCaseResubmission = {
  cycle: number;
  submittedAt: string;
  submittedByName: string | null;
  reasonNote: string | null;
  previousFeedback: ReviewCaseApprovalFeedback[];
};

export type ReviewCaseApprovalStep = {
  id: string;
  cycle: number;
  level: number;
  groupId: string;
  name: string;
  status: string;
  decidedById: string | null;
  decidedByName?: string | null;
  decidedAt: string | null;
  reasonNote: string | null;
};

export type ValidationErrorItem = {
  code: string;
  path: string;
  message: string;
};

export type ReviewAreaDraft = {
  value?: string | null;
  unit?: string | null;
};

export type ReviewMoneyDraft = {
  amount?: string | null;
  currency?: string | null;
};

export type ReviewPropertyDraft = {
  propertyType?: string | null;
  subType?: string | null;
  title?: string | null;
  description?: string | null;
  possessionStatus?: string | null;
  ownershipType?: string | null;
  ownershipOfProperty?: string | null;
  titleDeedType?: string | null;
  address?: {
    line1?: string | null;
    locality?: string | null;
    district?: string | null;
    city?: string | null;
    state?: string | null;
    postalCode?: string | null;
    country?: string | null;
  } | null;
  area?: ReviewAreaDraft | null;
  builtUpArea?: ReviewAreaDraft | null;
  carpetArea?: ReviewAreaDraft | null;
  pricePerSqFeet?: number | string | null;
  latitude?: string | null;
  longitude?: string | null;
  nearestLandmark?: string | null;
  isLoanAvailable?: boolean | null;
  isCorner?: boolean | null;
  facing?: string | null;
  furnishing?: string | null;
  floor?: string | null;
  totalFloors?: string | null;
  unitsOnFloor?: number | null;
  rooms?: number | null;
  bathrooms?: number | null;
  carParking?: number | null;
  amenities?: string[] | null;
  projectName?: string | null;
  developerName?: string | null;
  ageOfConstruction?: string | number | null;
  waterAvailability?: string | null;
  electricityStatus?: string | null;
  highlights?: string | null;
  symbolicPossessionOn?: string | null;
  physicalPossessionOn?: string | null;
  ownerName?: string | null;
  borrowerName?: string | null;
  borrowerAddress?: string | null;
  guarantorName?: string | null;
  guarantorAddress?: string | null;
};

export type ReviewAuctionDraft = {
  generalOfficerName?: string | null;
  generalOfficerDesignation?: string | null;
  incrementPrice?: ReviewMoneyDraft | null;
  incrementPriceDuringExtension?: ReviewMoneyDraft | null;
  extensionTriggerWindowMinutes?: number | null;
  extensionDurationMinutes?: number | null;

  bankName?: string | null;
  bankBranch?: string | null;
  bankAddress?: string | null;
  branchIfsc?: string | null;
  reservePrice?: ReviewMoneyDraft | null;
  emdAmount?: ReviewMoneyDraft | null;
  indicativeMarketValue?: ReviewMoneyDraft | number | string | null;
  emdStartsAt?: string | null;
  emdDeadlineAt?: string | null;
  auctionStartsAt?: string | null;
  auctionEndsAt?: string | null;
  inspectionAt?: string | null;
  inspectionEndsAt?: string | null;
  status?: string | null;
  legalAction?: string | null;
  sourceAuctionId?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  authorisedOfficer?: string | null;
  officerPhone?: string | null;
};

export type ReviewContribution = {
  candidateId: string;
  version: number;
  status: string;
  queueDisposition: string;
  effective?: {
    assetClass?: string | null;
    property?: ReviewPropertyDraft;
    auction?: ReviewAuctionDraft;
    sourcePropertyId?: string | null;
  };
  sourceCode?: string | null;
  sourceUrl?: string | null;
  observedAt?: string | null;
  sourceId?: string | null;
};

export type ReviewCaseDetail = {
  reviewCase: {
    id: string;
    /** Permanent Auctra-issued reference, e.g. "REV-000123". Optional during staged rollout. */
    reviewReference?: string;
    reviewSubjectKey: string;
    caseType: ReviewCaseType;
    status: ReviewCaseStatus;
    catalogueActionIntent: CatalogueActionIntent;
    canonicalPropertyId: string | null;
    recrawlReset?: boolean;
    awaitingPublish?: boolean;
    version: number;
    openedAt: string;
    closedAt: string | null;
  };
  mergedDraft: NonNullable<ReviewContribution["effective"]>;
  contributions?: ReviewContribution[];
  validationErrors: ValidationErrorItem[];
  possibleMatches: PossiblePropertyMatch[];
  conflicts?: {
    path: string;
    options: Array<{
      value: unknown;
      sources: Array<{
        candidateId: string;
        sourceId: string;
        sourceCode: string;
        observedAt: string;
      }>;
    }>;
  }[];
  union?: {
    fields: any[];
    conflicts: any[];
  };
  documents?: ApprovalDocumentPreview[];
  images?: Array<{
    fileName: string;
    label: string;
    url?: string | null;
    checksumSha256?: string;
  }>;
  source?: {
    sourceCode?: string | null;
    sourceId?: string | null;
    sourceUrl?: string | null;
    observedAt?: string | null;
    sourcePropertyId?: string | null;
  };
  approval?: {
    cycle: number;
    submittedForApprovalAt: string | null;
    approvalInProgress?: boolean;
    items: ReviewCaseApprovalStep[];
    feedback?: ReviewCaseApprovalFeedback | null;
    /** Latest decision per subject in this cycle (property and auction messages both kept). */
    feedbackItems?: ReviewCaseApprovalFeedback[];
    /** Subjects currently sent back; only these are editable by the data steward. */
    returnedSubjects?: Array<"PROPERTY" | "AUCTION">;
    /** Set when this round was resubmitted after a send back. */
    resubmission?: ReviewCaseResubmission | null;
    activity?: { property: ReviewActivityPage; auction: ReviewActivityPage };
  };
  existingCatalogue?: {
    property?: {
      publicId: string;
      reference?: string;
      status?: string;
      title?: string | null;
    } | null;
    auction?: {
      publicId: string;
    } | null;
  };
};
