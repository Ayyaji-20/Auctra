import type { ReviewCaseDetail } from "@/lib/api/types/review";

type ReviewConflictsProps = {
  conflicts?: NonNullable<ReviewCaseDetail["conflicts"]>;
  contributions?: NonNullable<ReviewCaseDetail["contributions"]>;
  detail?: ReviewCaseDetail;
};

/**
 * Top banner removed per requirement:
 * Differing source values are rendered minimally and directly at the respective field input.
 */
export function ReviewConflicts(_props: ReviewConflictsProps) {
  return null;
}

