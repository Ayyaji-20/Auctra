import { listReviewCases } from "@/lib/api/resources/review-cases";
import type { ReviewCaseListResult } from "@/lib/api/resources/review-cases";
import type { ReviewCaseListQuery } from "@/lib/api/types/review";
import { loadResult } from "@/lib/api/load-result";

const EMPTY: ReviewCaseListResult = { items: [], total: 0, nextCursor: null };

/** Server-side only loader for review cases with permission gating. */
export async function loadReviewCasesIfAllowed(
  allowed: boolean,
  query: ReviewCaseListQuery,
  message: string,
) {
  if (!allowed) {
    return { ok: true as const, data: EMPTY, requestId: null };
  }
  return loadResult(() => listReviewCases(query), message);
}
