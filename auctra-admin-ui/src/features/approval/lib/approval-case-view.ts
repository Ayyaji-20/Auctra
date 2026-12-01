import { isApprovalReturned } from "@/features/approval/lib/returned-approval";
import { getReviewApprovalWorkspace } from "@/features/review/api/review-approval";
import {
  getReviewCase,
  normalizeReviewCaseDetail,
} from "@/lib/api/resources/review-cases";
import type { ReviewCaseApprovalWorkspace } from "@/lib/api/types/approval";
import type { ReviewCaseDetail } from "@/lib/api/types/review";

export async function loadApprovalCaseView(
  id: string,
  canApprove: boolean,
  tab?: string,
): Promise<{
  detail: ReviewCaseDetail;
  workspace: ReviewCaseApprovalWorkspace | null;
}> {
  if (!canApprove || tab === "rejected")
    return { detail: await getReviewCase(id), workspace: null };
  const detail = await getReviewApprovalWorkspace(id);
  const awaiting =
    detail.reviewCase.status === "OPEN" &&
    !detail.reviewCase.awaitingPublish &&
    (isApprovalReturned(detail) ||
      (detail.approval?.approvalInProgress ??
        detail.contributions?.some(
          (item) =>
            item.queueDisposition === "QUEUE" &&
            item.status === "PENDING_APPROVAL",
        )));
  // The read-only view needs the same derived images and source as getReviewCase;
  // the raw workspace response does not include them.
  return {
    detail: awaiting ? detail : normalizeReviewCaseDetail(detail),
    workspace: awaiting ? detail : null,
  };
}
