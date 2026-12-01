import type { ReviewActivityItem } from "@/lib/api/types/activity";

const ECHOED_CASE_ACTIONS = new Set([
  "REVIEW_CASE_REJECTED",
  "REVIEW_CASE_CHANGES_REQUESTED",
  "REVIEW_CASE_SENT_BACK",
]);

function sameMoment(left: string, right: string) {
  const a = Date.parse(left);
  const b = Date.parse(right);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 120_000;
}

/**
 * A subject decision, and the legacy resubmit, also write a case-level row
 * with the same note and actor. Keep the more specific row.
 */
export function withoutDuplicateSteps(items: ReviewActivityItem[]) {
  return items.filter((item) => {
    if (!ECHOED_CASE_ACTIONS.has(item.action)) return true;
    const note = item.reasonNote?.trim() ?? "";
    return !items.some((other) => {
      if (other.id === item.id || !sameMoment(item.createdAt, other.createdAt))
        return false;
      if ((other.actorName ?? "") !== (item.actorName ?? "")) return false;
      if ((other.reasonNote?.trim() ?? "") !== note) return false;
      return (
        other.action === "REVIEW_CASE_SUBJECT_REJECTED" ||
        other.action === "REVIEW_CASE_SUBJECT_CHANGES_REQUESTED" ||
        other.action === "REVIEW_CASE_SUBMITTED_FOR_APPROVAL"
      );
    });
  });
}
