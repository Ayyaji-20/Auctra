"use client";

import { SubjectActivityHistory } from "@/features/approval/components/SubjectActivityHistory";
import { ApprovalFeedbackList } from "@/features/review/components/ReviewApprovalPanel";
import { ChangesCard } from "@/features/review/components/ReviewChangesSummary";
import { subjectReviewActivity } from "@/features/approval/lib/subject-activity";
import { ResubmissionNotice } from "@/features/approval/components/ResubmissionNotice";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import type {
  ReviewCaseApprovalWorkspace,
  ReviewSubjectKind,
} from "@/lib/api/types/approval";

export function SubjectReviewActivity({
  detail,
  kind,
  workspace,
}: {
  detail: ReviewCaseDetail;
  kind: ReviewSubjectKind;
  workspace?: ReviewCaseApprovalWorkspace;
}) {
  const { feedback, returned, previous, recrawl, hasResubmission } =
    subjectReviewActivity(detail, kind, workspace);
  const key = kind === "PROPERTY" ? "property" : "auction";
  const history = detail.approval?.activity?.[key];
  if (history)
    return (
      <SubjectActivityHistory
        key={detail.reviewCase.id + kind + detail.reviewCase.version}
        id={detail.reviewCase.id}
        kind={kind}
        initial={history}
      />
    );
  const unavailable = Boolean(
    detail.approval?.resubmission &&
    (!workspace || !workspace.workspace.previousSubjects?.[key]),
  );
  return (
    <div className="space-y-5">
      <ApprovalFeedbackList items={feedback} />
      {hasResubmission && detail.approval?.resubmission ? (
        <ResubmissionNotice
          resubmission={detail.approval.resubmission}
          subjectKind={kind}
        />
      ) : null}
      <ChangesCard title="Changes since sent back" changes={returned} />
      <ChangesCard title="Changes since last approval" changes={previous} />
      <ChangesCard title="Changes from latest crawl" changes={recrawl} />
      {!feedback.length &&
      !returned.length &&
      !previous.length &&
      !recrawl.length &&
      (!hasResubmission || unavailable) ? (
        <p className="rounded-xl border border-ink-200 bg-white p-5 text-sm text-ink-500">
          {unavailable
            ? "The earlier version is unavailable for comparison."
            : "No Activity Record."}
        </p>
      ) : null}
    </div>
  );
}
