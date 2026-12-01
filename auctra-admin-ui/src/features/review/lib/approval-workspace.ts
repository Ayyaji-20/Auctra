import type {
  ReviewCaseApprovalStep,
  ReviewCaseDetail,
} from "@/lib/api/types/review";

export type ReviewWorkspaceFrom = "properties" | "auctions" | "review";

export function parseWorkspaceFrom(value: string | undefined): ReviewWorkspaceFrom {
  if (value === "properties" || value === "auctions") {
    return value;
  }
  return "review";
}

export function isSuperAdminGroup(groupCodes: string[]) {
  return groupCodes.includes("SUPER_ADMIN");
}

function lowerLevelsApproved(
  steps: ReviewCaseApprovalStep[],
  level: number,
) {
  return steps
    .filter((step) => step.level < level)
    .every((step) => step.status === "APPROVED");
}

/** Pending step the current user may act on (superadmin: first pending level). */
export function userPendingApprovalStep(
  steps: ReviewCaseApprovalStep[] | undefined,
  groupIds: string[],
  isSuperAdmin: boolean,
): ReviewCaseApprovalStep | null {
  const items = steps ?? [];
  const pending = items
    .filter((step) => step.status === "PENDING")
    .sort((left, right) => left.level - right.level);
  if (pending.length === 0) {
    return null;
  }
  if (isSuperAdmin) {
    return pending[0] ?? null;
  }
  const mine = new Set(groupIds);
  return (
    pending.find(
      (step) => mine.has(step.groupId) && lowerLevelsApproved(items, step.level),
    ) ?? null
  );
}

/** When the user cannot approve yet, name of the group blocking them. */
export function waitingOnGroupLabel(
  steps: ReviewCaseApprovalStep[] | undefined,
  groupIds: string[],
  isSuperAdmin: boolean,
): string | null {
  if (isSuperAdmin) {
    return null;
  }
  const items = steps ?? [];
  const pending = items
    .filter((step) => step.status === "PENDING")
    .sort((left, right) => left.level - right.level);
  if (pending.length === 0) {
    return null;
  }
  if (userPendingApprovalStep(steps, groupIds, false)) {
    return null;
  }
  return pending[0]?.name ?? "another approver group";
}

export function approvalInProgressForDetail(detail: ReviewCaseDetail) {
  const candidate = detail.contributions?.find(
    (item) => item.queueDisposition === "QUEUE",
  );
  return (
    detail.approval?.approvalInProgress ??
    (candidate?.status === "PENDING_APPROVAL" ||
      (detail.approval?.items ?? []).some((step) => step.status === "PENDING"))
  );
}

export function isApprovalWorkspace(
  detail: ReviewCaseDetail,
  from: ReviewWorkspaceFrom,
  canApprove: boolean,
) {
  return (
    canApprove &&
    (from === "properties" || from === "auctions") &&
    approvalInProgressForDetail(detail)
  );
}

export function workspaceExitHref(
  from: ReviewWorkspaceFrom,
  tab?: string,
): string {
  if (from === "auctions") {
    return tab === "rejected"
      ? "/admin/auctions?tab=rejected"
      : "/admin/auctions?tab=awaiting";
  }
  if (from === "properties") {
    return tab === "rejected"
      ? "/admin/properties?tab=rejected"
      : "/admin/properties?tab=awaiting";
  }
  return "/admin/review";
}

export function reviewCaseHref(
  reviewCaseId: string,
  from: ReviewWorkspaceFrom,
  tab?: string,
) {
  if (from === "review") {
    return `/admin/review/${reviewCaseId}`;
  }
  const params = new URLSearchParams({ from });
  if (tab) {
    params.set("tab", tab);
  }
  return `/admin/review/${reviewCaseId}?${params.toString()}`;
}
