import type { ReviewCaseApprovalStep } from "@/lib/api/types/review";

/** groupId for POST /decisions, only when more than one step is pending. */
export function decisionGroupId(
  steps: ReviewCaseApprovalStep[] | undefined,
  groupIds: string[],
) {
  const pending = (steps ?? []).filter((step) => step.status === "PENDING");
  if (pending.length < 2) {
    return undefined;
  }
  const mine = new Set(groupIds.filter(Boolean));
  const matched = pending.filter((step) => mine.has(step.groupId));
  const chosen = (matched.length > 0 ? matched : pending).sort(
    (left, right) => left.level - right.level,
  )[0];
  return chosen?.groupId;
}
