"use server";
import { getSessionAccess } from "@/lib/api/server-session";
import {
  canReviewCandidates,
  canApproveCandidates,
} from "@/lib/auth/permissions";
import {
  parseQueueParams,
  toListQuery,
  type ReviewQueueParams,
} from "@/features/review/lib/queue-params";
import { loadReviewCasesIfAllowed } from "@/features/review/lib/load-queue";
import { totalLabelOf } from "@/lib/ui/total-label";

function queueForRole(
  params: ReviewQueueParams,
  canReview: boolean,
  canApprove: boolean,
): ReviewQueueParams {
  if (canReview || !canApprove) {
    return { ...params, inbox: "" };
  }
  return { ...params, inbox: "approval", view: "", status: "OPEN" };
}

/** The review-queue total for these filters, as shown on the button ("10,000+" when capped). */
export async function getReviewQueueCount(formData: FormData): Promise<string> {
  const paramsData: Record<string, string | string[]> = {};
  for (const [key, value] of Array.from(formData.entries())) {
    paramsData[key] = value.toString();
  }

  const rawParams = parseQueueParams(paramsData);
  const session = await getSessionAccess();
  if (session.status !== "ok") return "0";
  const permissions = session.permissions;

  const canReview = canReviewCandidates(permissions);
  const canApprove = canApproveCandidates(permissions);
  const canReadQueue = canReview || canApprove;

  const params = queueForRole(rawParams, canReview, canApprove);

  if (params.view === "missing-from-source") {
    return "0";
  }

  const catRes = await loadReviewCasesIfAllowed(
    canReadQueue,
    { ...toListQuery(params), limit: "1" },
    "",
  );
  return totalLabelOf(catRes) ?? "0";
}
