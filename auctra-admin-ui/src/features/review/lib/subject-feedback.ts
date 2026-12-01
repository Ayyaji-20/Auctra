import type {
  ReviewCaseApprovalFeedback,
  ReviewCaseDetail,
} from "@/lib/api/types/review";
import type { ReviewSubjectKind } from "@/lib/api/types/approval";

export function feedbackForSubject(
  items: ReviewCaseApprovalFeedback[],
  kind: ReviewSubjectKind,
) {
  return items.filter((item) =>
    item.subjectKind
      ? item.subjectKind === kind
      : !item.affectedSubjects?.length || item.affectedSubjects.includes(kind),
  );
}

export function currentSubjectFeedback(
  detail: ReviewCaseDetail,
  kind: ReviewSubjectKind,
) {
  const approval = detail.approval;
  const items = approval?.feedbackItems?.length
    ? approval.feedbackItems
    : approval?.feedback
      ? [approval.feedback]
      : [];
  return feedbackForSubject(items, kind).filter(
    (item) => item.cycle === approval?.cycle,
  );
}
