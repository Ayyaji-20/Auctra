import type { AccessGroup } from "@/lib/api/types/session";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import {
  canAccessCatalogue,
  canApproveCandidates,
  canReviewCandidates,
} from "@/lib/auth/permissions";
import {
  approvalInProgressForDetail,
  isSuperAdminGroup,
  userPendingApprovalStep,
  waitingOnGroupLabel,
  type ReviewWorkspaceFrom,
} from "@/features/review/lib/approval-workspace";

/** What this operator may do with the review draft: edit, submit for approval, or decide a step. */
export function reviewDraftAccess({
  detail,
  hasCandidate,
  permissions,
  groups,
  workspaceFrom,
  scopedEditor,
}: {
  detail: ReviewCaseDetail;
  hasCandidate: boolean;
  permissions: string[];
  groups: AccessGroup[];
  workspaceFrom: ReviewWorkspaceFrom;
  scopedEditor?: { eligible: boolean };
}) {
  const groupCodes = groups.map((group) => group.code);
  const groupIds = groups.map((group) => group.id);
  const canReview = canReviewCandidates(permissions);
  const canApproveRole = canApproveCandidates(permissions);
  const hasCatalogue = canAccessCatalogue(groupCodes, permissions);
  const approvalInProgress = approvalInProgressForDetail(detail);
  const caseOpen = detail.reviewCase.status === "OPEN" && hasCandidate;
  const superAdmin = isSuperAdminGroup(groupCodes);
  const pendingStep = userPendingApprovalStep(
    detail.approval?.items,
    groupIds,
    superAdmin,
  );
  const waitingOnGroup = waitingOnGroupLabel(
    detail.approval?.items,
    groupIds,
    superAdmin,
  );
  const approvalWorkspace =
    scopedEditor != null ||
    (canApproveRole &&
      approvalInProgress &&
      (workspaceFrom === "properties" ||
        workspaceFrom === "auctions" ||
        (workspaceFrom === "review" && !hasCatalogue)));
  const mayEditFields = scopedEditor
    ? scopedEditor.eligible
    : caseOpen &&
      ((canReview && !approvalInProgress) ||
        (canApproveRole &&
          approvalInProgress &&
          pendingStep != null &&
          approvalWorkspace));
  const canSubmit = Boolean(
    !scopedEditor && caseOpen && canReview && !approvalInProgress,
  );
  const canDecide = Boolean(
    !scopedEditor &&
    caseOpen &&
    canApproveRole &&
    approvalInProgress &&
    pendingStep != null &&
    approvalWorkspace,
  );
  return {
    groupIds,
    approvalInProgress,
    superAdmin,
    pendingStep,
    waitingOnGroup,
    approvalWorkspace,
    mayEditFields,
    canSubmit,
    canDecide,
  };
}
