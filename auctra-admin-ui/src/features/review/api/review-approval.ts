import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import { ApiError } from "@/lib/api/errors";
import type {
  ReviewCaseApprovalWorkspace,
  ReviewPairApprovalBody,
  ReviewPairSubmitBody,
  ReviewSubjectDecisionBody,
  ReviewWorkspaceSaveBody,
} from "@/lib/api/types/approval";

async function requestWorkspace(
  id: string,
  options: { method: "GET" } | { method: "POST" | "PATCH"; body: unknown },
  action = "",
): Promise<ReviewCaseApprovalWorkspace> {
  const detail = await apiRequestAuthed<ReviewCaseApprovalWorkspace>(
    `/api/v1/operations/reviewCases/${encodeURIComponent(id)}/approval-workspace${action}`,
    options,
  );
  const workspace = detail?.workspace;
  if (
    !workspace ||
    detail.reviewCase?.id !== id ||
    !Number.isInteger(workspace.caseVersion) ||
    workspace.caseVersion <= 0 ||
    workspace.caseVersion !== detail.reviewCase.version ||
    !Number.isInteger(workspace.cycle) ||
    workspace.cycle < 0 ||
    !Array.isArray(workspace.candidateVersions) ||
    workspace.subjects?.property?.kind !== "PROPERTY" ||
    workspace.subjects?.auction?.kind !== "AUCTION" ||
    !Array.isArray(workspace.documents?.property) ||
    !Array.isArray(workspace.documents?.auction) ||
    !Array.isArray(workspace.documents?.unassigned) ||
    !Array.isArray(workspace.signoffs?.current) ||
    !Array.isArray(workspace.signoffs?.eligibleGroupIds) ||
    !workspace.actions?.approvePair
  ) {
    throw new ApiError({
      message:
        "Couldn't open this review. Reload the page.",
      status: 502,
      code: "APPROVAL_WORKSPACE_UNAVAILABLE",
      retryable: false,
    });
  }
  // Preserve backend evidence and document groups without legacy fallback values.
  return detail;
}

export function getReviewApprovalWorkspace(id: string) {
  return requestWorkspace(id, { method: "GET" });
}

export function saveReviewApprovalDraft(
  id: string,
  body: ReviewWorkspaceSaveBody,
) {
  return requestWorkspace(id, { method: "PATCH", body }, "/draft");
}

export function submitReviewApprovalPair(
  id: string,
  body: ReviewPairSubmitBody,
) {
  return requestWorkspace(id, { method: "POST", body }, "/submit");
}

export function approveReviewPair(id: string, body: ReviewPairApprovalBody) {
  return requestWorkspace(id, { method: "POST", body }, "/approve");
}

export function decideReviewSubject(
  id: string,
  body: ReviewSubjectDecisionBody,
) {
  return requestWorkspace(id, { method: "POST", body }, "/subject-decisions");
}
