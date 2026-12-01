import type { ReviewCaseDetail } from "@/lib/api/types/review";
import type {
  ReviewCaseApprovalWorkspace,
  ReviewSubjectKind,
} from "@/lib/api/types/approval";
import {
  changesFromPreviousRun,
  changesFromRecrawl,
  changesSinceSentBack,
} from "@/features/review/lib/changes";
import { withoutDuplicateSteps } from "@/features/approval/lib/activity-history";
import {
  currentSubjectFeedback,
  feedbackForSubject,
} from "@/features/review/lib/subject-feedback";

export function subjectReviewActivity(
  detail: ReviewCaseDetail,
  kind: ReviewSubjectKind,
  workspace?: ReviewCaseApprovalWorkspace,
) {
  const feedback = currentSubjectFeedback(detail, kind);
  const returned = workspace ? changesSinceSentBack(workspace, kind) : [];
  const previous = changesFromPreviousRun(detail, kind);
  const recrawl = changesFromRecrawl(detail, kind);
  const resubmission = detail.approval?.resubmission;
  const hasResubmission = Boolean(
    resubmission &&
    feedbackForSubject(resubmission.previousFeedback, kind).length,
  );
  const history =
    detail.approval?.activity?.[kind === "PROPERTY" ? "property" : "auction"];
  const historyCount = history
    ? history.nextCursor
      ? history.total
      : withoutDuplicateSteps(history.items).length
    : null;
  return {
    feedback,
    returned,
    previous,
    recrawl,
    hasResubmission,
    count:
      historyCount ??
      feedback.length +
        returned.length +
        previous.length +
        recrawl.length +
        (hasResubmission ? 1 : 0),
  };
}
