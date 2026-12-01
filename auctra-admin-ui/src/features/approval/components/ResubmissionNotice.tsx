import { feedbackForSubject } from "@/features/review/lib/subject-feedback";
import type { ReviewSubjectKind } from "@/lib/api/types/approval";
import { ApprovalFeedbackList } from "@/features/review/components/ReviewApprovalPanel";
import type { ReviewCaseResubmission } from "@/lib/api/types/review";

function formatSubmittedAt(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/**
 * Shown to approvers when a round was sent back and then resubmitted: what was
 * asked for, who resubmitted it, and any note they left.
 */
export function ResubmissionNotice({
  resubmission,
  subjectKind,
}: {
  resubmission: ReviewCaseResubmission;
  subjectKind?: ReviewSubjectKind;
}) {
  const feedback = subjectKind
    ? feedbackForSubject(resubmission.previousFeedback, subjectKind)
    : resubmission.previousFeedback;
  if (!feedback.length) return null;
  const byLine = [
    resubmission.submittedByName ? `by ${resubmission.submittedByName}` : null,
    formatSubmittedAt(resubmission.submittedAt),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section className="rounded-xl border border-ink-200 bg-white p-5 shadow-xs">
      <h2 className="text-sm font-semibold text-ink-800">
        Resubmitted after changes
      </h2>
      <p className="mt-1 text-xs text-ink-500">
        Resubmitted {byLine}. Updated fields are compared below.
      </p>
      {resubmission.reasonNote ? (
        <div className="mt-3 rounded-lg border border-success-100 bg-success-25 p-3">
          <p className="text-xs font-medium text-success-700">Note from sender</p>
          <p className="mt-1 text-sm text-ink-700">
            {resubmission.reasonNote}
          </p>
        </div>
      ) : null}
      <p className="mt-4 text-xs font-medium text-ink-500">
        What was requested
      </p>
      <ApprovalFeedbackList items={feedback} />
    </section>
  );
}
