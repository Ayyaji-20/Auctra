import type {
  ReviewCaseApprovalWorkspace,
  ReviewSubjectKind,
} from "@/lib/api/types/approval";

/**
 * Legacy rounds have no subject statuses, so the API returns no returnedSubjects;
 * their request-changes feedback gives the returned scope instead.
 */
function legacyReturnedScope(
  detail: ReviewCaseApprovalWorkspace,
): ReviewSubjectKind | "BOTH" | null {
  const feedback = detail.approval?.feedback;
  if (
    detail.approval?.returnedSubjects?.length ||
    feedback?.kind !== "REQUEST_CHANGES" ||
    feedback.cycle !== detail.workspace.cycle ||
    detail.approval?.approvalInProgress
  )
    return null;
  return feedback.subjectKind ?? "BOTH";
}

export function isApprovalReturned(
  detail: ReviewCaseApprovalWorkspace,
): boolean {
  return (
    Boolean(detail.approval?.returnedSubjects?.length) ||
    legacyReturnedScope(detail) !== null
  );
}

/** True when this specific subject was sent back for changes. */
export function isSubjectReturned(
  detail: ReviewCaseApprovalWorkspace,
  kind: ReviewSubjectKind,
): boolean {
  if (detail.approval?.returnedSubjects?.includes(kind)) return true;
  const legacy = legacyReturnedScope(detail);
  return legacy === "BOTH" || legacy === kind;
}
