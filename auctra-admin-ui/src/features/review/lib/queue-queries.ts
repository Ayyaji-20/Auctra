import type { ReviewCaseListQuery } from "@/lib/api/types/review";

export type ReviewCaseFilterFields = Pick<
  ReviewCaseListQuery,
  "q" | "city" | "bankName" | "propertyType" | "sort"
>;

/** Steward To review: DRAFT and not sent back for correction. */
export function toReviewQuery(
  filters: ReviewCaseFilterFields = {},
): ReviewCaseListQuery {
  return {
    primaryCandidateStatus: "DRAFT",
    hasRequestedChanges: false,
    ...filters,
  };
}

/** Save for later — DRAFT cases last corrected by the current user. */
export function myDraftsQuery(
  filters: ReviewCaseFilterFields = {},
): ReviewCaseListQuery {
  return {
    view: "my-drafts",
    primaryCandidateStatus: "DRAFT",
    ...filters,
  };
}

/** Data entry done — candidate moved from DRAFT to PENDING_APPROVAL. Review Approved tab. */
export function submittedForApprovalQuery(
  filters: ReviewCaseFilterFields = {},
): ReviewCaseListQuery {
  return {
    view: "submitted-for-approval",
    ...filters,
  };
}

/** Needs correction: DRAFT after request-changes. Review only — not Auctions. */
export function needsCorrectionQuery(
  filters: ReviewCaseFilterFields = {},
): ReviewCaseListQuery {
  return {
    primaryCandidateStatus: "DRAFT",
    hasRequestedChanges: true,
    ...filters,
  };
}

// Stewards see pending cases; approvers use their group inbox.
export function pendingApprovalQuery(
  canReview: boolean,
  filters: ReviewCaseFilterFields = {},
): ReviewCaseListQuery {
  if (canReview) {
    return {
      primaryCandidateStatus: "PENDING_APPROVAL",
      ...filters,
    };
  }
  return { inbox: "approval", ...filters };
}

// Exclude approved updates held for publication from queue previews.
export function withoutAwaitingPublish<T extends { awaitingPublish?: boolean }>(
  items: T[],
): T[] {
  return items.filter((item) => item.awaitingPublish !== true);
}

/** Steward reject of a draft, including one sent back from approval. Review Rejected only. */
export function stewardRejectedQuery(
  filters: ReviewCaseFilterFields = {},
): ReviewCaseListQuery {
  return {
    status: "REJECTED",
    hasApprovalSteps: false,
    ...filters,
  };
}
