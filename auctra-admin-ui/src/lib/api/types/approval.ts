import type {
  ApprovalDocumentPreview,
  ReviewAuctionDraft,
  ReviewCaseApprovalStep,
  ReviewCaseDetail,
  ReviewDecisionReasonCode,
  ReviewPropertyDraft,
} from "@/lib/api/types/review";

export type ReviewSubjectKind = "PROPERTY" | "AUCTION";

export type ReviewedSubjectReference = {
  id: string;
  revision: number;
  contentHash: string;
};

export type PreviousSubjectReference =
  ReviewedSubjectReference | { id: null; revision: null; contentHash: null };

export type ReviewWorkspaceSubject = {
  kind: ReviewSubjectKind;
  id: string | null;
  subjectKey: string | null;
  status: "UNKNOWN" | "PENDING" | "APPROVED" | "REJECTED" | "CHANGES_REQUESTED";
  revision: number | null;
  contentHash: string | null;
  snapshotData: unknown;
  matchesCurrentDraft: boolean | null;
  approvalRetained: boolean;
};

export type ReviewWorkspaceBlocker =
  | "CASE_NOT_OPEN"
  | "AWAITING_PUBLICATION"
  | "NO_APPROVE_PERMISSION"
  | "NO_EDIT_PERMISSION"
  | "NO_ELIGIBLE_APPROVAL_STEP"
  | "NOT_SUBMITTED"
  | "NO_QUEUED_CANDIDATE"
  | "SUBJECTS_NOT_INITIALIZED"
  | "SUBJECT_NOT_PENDING"
  | "SUBJECT_NOT_RETURNED"
  | "SUBJECT_CONTENT_CHANGED"
  | "MISSING_PROPERTY"
  | "MISSING_AUCTION"
  | "UNRESOLVED_CONFLICTS"
  | "INVALID_REVIEW_DATA"
  | "APPROVALS_INCOMPLETE"
  | "PUBLICATION_CHECK_REQUIRED";

export type ReviewWorkspacePreviousSubject = {
  kind: ReviewSubjectKind;
  cycle: number;
  status: string;
  snapshotData: unknown;
};

export type ReviewWorkspaceAction = {
  eligible: boolean;
  blockers: ReviewWorkspaceBlocker[];
};

export type ReviewWorkspaceDocument = Required<
  Pick<
    ApprovalDocumentPreview,
    | "checksumSha256"
    | "documentType"
    | "originalFilename"
    | "mimeType"
    | "byteSize"
    | "defaultIsPublic"
    | "sourceOrigin"
    | "sourceLabel"
  >
> & {
  sourceReferences?: ApprovalDocumentPreview["sourceReferences"];
  url: string | null;
};

export type ReviewCandidateVersion = { candidateId: string; version: number };

export type ReviewCaseApprovalWorkspace = ReviewCaseDetail & {
  workspace: {
    caseVersion: number;
    cycle: number;
    candidateVersions: ReviewCandidateVersion[];
    subjects: {
      property: ReviewWorkspaceSubject;
      auction: ReviewWorkspaceSubject;
    };
    /** Earlier-round versions, set only after a resubmission. */
    previousSubjects?: {
      property: ReviewWorkspacePreviousSubject | null;
      auction: ReviewWorkspacePreviousSubject | null;
    };
    documents: {
      property: ReviewWorkspaceDocument[];
      auction: ReviewWorkspaceDocument[];
      unassigned: ReviewWorkspaceDocument[];
    };
    signoffs: {
      current: Array<
        ReviewCaseApprovalStep & { matchesCurrentSubjects: boolean }
      >;
      completed: number;
      total: number;
      eligibleGroupIds: string[];
    };
    actions: {
      edit: ReviewWorkspaceAction;
      editProperty: ReviewWorkspaceAction;
      editAuction: ReviewWorkspaceAction;
      approvePair: ReviewWorkspaceAction;
      requestPropertyChanges: ReviewWorkspaceAction;
      rejectPropertyAndAuction: ReviewWorkspaceAction;
      requestAuctionChanges: ReviewWorkspaceAction;
      rejectAuction: ReviewWorkspaceAction;
    };
    publication: {
      approvalPrerequisitesMet: boolean;
      blockers: ReviewWorkspaceBlocker[];
    };
    dataIssues: Array<{ path: string; message: string }>;
  };
};

export type ReviewPairApprovalBody = {
  version: number;
  cycle: number;
  candidateVersions: ReviewCandidateVersion[];
  subjects: {
    property: ReviewedSubjectReference;
    auction: ReviewedSubjectReference;
  };
  groupId?: string;
  reasonCode?: ReviewDecisionReasonCode;
  reasonNote?: string;
};

export type ReviewPairSubmitBody = {
  version: number;
  cycle: number;
  candidateVersions: ReviewCandidateVersion[];
  subjects: {
    property: PreviousSubjectReference;
    auction: PreviousSubjectReference;
  };
  reasonNote?: string;
};

export type ReviewSubjectDecisionBody = ReviewPairApprovalBody & {
  subjectKind: ReviewSubjectKind;
  decision: "REQUEST_CHANGES" | "REJECT";
  reasonNote: string;
};

export type ReviewWorkspaceSaveBody = {
  version: number;
  cycle: number;
  candidateId: string;
  candidateVersion: number;
  reasonCode: "DATA_FIX" | "FORMAT_FIX" | "MISSING_FIELD" | "OTHER";
  reasonNote?: string;
} & (
  | { subjectId: string; subjectRevision: number }
  | { subjectId: null; subjectRevision: null }
) &
  (
    | {
        subjectKind: "PROPERTY";
        corrections: {
          property: Partial<ReviewPropertyDraft>;
          auction?: never;
        };
      }
    | {
        subjectKind: "AUCTION";
        corrections: {
          auction: Partial<
            Omit<ReviewAuctionDraft, "authorisedOfficer" | "officerPhone">
          >;
          property?: never;
        };
      }
  );
