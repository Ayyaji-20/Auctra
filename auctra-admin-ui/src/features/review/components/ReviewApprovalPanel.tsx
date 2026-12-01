import { CheckCircle2, Clock, RotateCcw, XCircle } from "lucide-react";
import type {
  ReviewCaseApprovalFeedback,
  ReviewCaseApprovalStep,
  ReviewCaseDetail,
} from "@/lib/api/types/review";
import { formatApproverGroupName } from "@/features/review/lib/paired-approval";

type ReviewApprovalPanelProps = {
  detail: ReviewCaseDetail;
};

function formatDecidedAt(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function currentCycleItems(detail: ReviewCaseDetail): ReviewCaseApprovalStep[] {
  const cycle = detail.approval?.cycle;
  const items = detail.approval?.items ?? [];
  if (cycle == null) {
    return items;
  }
  return items.filter((step) => step.cycle === cycle);
}

function activeProgressItems(
  items: ReviewCaseApprovalStep[],
): ReviewCaseApprovalStep[] {
  return items.filter((step) => step.status !== "CANCELLED");
}

export function ApprovalFeedbackCallout({
  feedback,
}: {
  feedback: ReviewCaseApprovalFeedback;
}) {
  const title =
    feedback.kind === "REJECTED" ? "Rejected" : "Sent back for changes";
  const decidedAt = formatDecidedAt(feedback.decidedAt);
  const byLine = [
    feedback.decidedByName
      ? feedback.groupName
        ? `by ${feedback.decidedByName} (${formatApproverGroupName(feedback.groupName)})`
        : `by ${feedback.decidedByName}`
      : null,
    decidedAt,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="mt-3 rounded-lg border border-error-200 bg-error-50 p-3">
      <p className="text-sm font-medium text-error-700">
        {feedback.subjectKind === "PROPERTY"
          ? "Property · "
          : feedback.subjectKind === "AUCTION"
            ? "Auction · "
            : ""}
        {title}
      </p>
      {feedback.reasonNote ? (
        <p className="mt-1 text-sm text-ink-700">{feedback.reasonNote}</p>
      ) : null}
      {byLine ? <p className="mt-1 text-xs text-ink-500">{byLine}</p> : null}
    </div>
  );
}

/** Every current decision message (property and auction), newest data first. */
export function approvalFeedbackItems(
  approval: ReviewCaseDetail["approval"],
): ReviewCaseApprovalFeedback[] {
  if (approval?.feedbackItems?.length) return approval.feedbackItems;
  return approval?.feedback ? [approval.feedback] : [];
}

export function ApprovalFeedbackList({
  items,
}: {
  items: ReviewCaseApprovalFeedback[];
}) {
  return (
    <>
      {items.map((item) => (
        <ApprovalFeedbackCallout
          key={`${item.subjectKind ?? "case"}-${item.kind}-${item.decidedAt}`}
          feedback={item}
        />
      ))}
    </>
  );
}

function RecrawlResetNotice() {
  return (
    <div className="mt-3 rounded-lg border border-warning-200 bg-warning-50 p-3">
      <p className="text-sm font-medium text-warning-700">
        Approval auto-reverted
      </p>
      <p className="mt-1 text-xs text-ink-700">
        The latest crawl found changes to this listing on the portal, so the
        approval cycle was reset to draft. Review the changes and submit for
        approval again.
      </p>
    </div>
  );
}

/** Approval cycle and step status for the review sidebar. */
export function ReviewApprovalPanel({ detail }: ReviewApprovalPanelProps) {
  const items = detail.approval?.items ?? [];
  const cycleItems = currentCycleItems(detail);
  const progressItems = activeProgressItems(cycleItems);
  const allCurrentCancelled =
    cycleItems.length > 0 && progressItems.length === 0;
  const feedbackItems = approvalFeedbackItems(detail.approval);
  const feedback = feedbackItems[0] ?? null;
  const hasSubmitted = Boolean(detail.approval?.submittedForApprovalAt);
  const cycle = detail.approval?.cycle;

  const isRecrawlReset = Boolean(detail.reviewCase?.recrawlReset);

  if (items.length === 0 && !hasSubmitted && !feedback && !isRecrawlReset) {
    return null;
  }

  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm font-semibold">Approval</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Review cycle {cycle ?? "—"}
        {isRecrawlReset
          ? " · auto-reverted"
          : allCurrentCancelled
            ? " · sent back"
            : hasSubmitted
              ? ` · submitted ${detail.approval?.submittedForApprovalAt}`
              : ""}
      </p>
      {isRecrawlReset ? <RecrawlResetNotice /> : null}
      <ApprovalFeedbackList items={feedbackItems} />
      {!allCurrentCancelled && progressItems.length > 0 ? (
        <ul className="mt-3 grid gap-2 text-sm">
          {progressItems.map((step) => (
            <li key={step.id}>
              <p className="font-medium">
                L{step.level} {step.name} · {step.status}
                {step.decidedByName ? ` by ${step.decidedByName}` : ""}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Catalogue-styled approval sidebar for property case overview. */
export function PropertyApprovalSidebar({
  detail,
  showFeedback = true,
}: {
  detail: ReviewCaseDetail;
  showFeedback?: boolean;
}) {
  const cycleItems = currentCycleItems(detail);
  const progressItems = activeProgressItems(cycleItems);
  const allCurrentCancelled =
    cycleItems.length > 0 && progressItems.length === 0;
  const feedbackItems = showFeedback
    ? approvalFeedbackItems(detail.approval)
    : [];
  const feedback = feedbackItems[0] ?? null;
  const cycle = detail.approval?.cycle;

  if (cycleItems.length === 0 && !feedback) {
    return null;
  }

  // A rejection ends the review: show who rejected and why, not the group
  // sign-off list (every group is cancelled, which reads as "changes requested").
  if (detail.reviewCase?.status === "REJECTED") {
    const recorded = approvalFeedbackItems(detail.approval);
    const rejectedStep = cycleItems.find((step) => step.status === "REJECTED");
    const rejection =
      recorded.find((item) => item.kind === "REJECTED") ??
      recorded[0] ??
      (rejectedStep
        ? {
            kind: "REJECTED" as const,
            reasonNote: rejectedStep.reasonNote,
            decidedByName: rejectedStep.decidedByName ?? null,
            decidedAt: rejectedStep.decidedAt,
            cycle: rejectedStep.cycle,
            groupName: rejectedStep.name,
          }
        : null);
    return (
      <aside className="h-fit rounded-xl border border-ink-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-ink-800">Rejection</h2>
        <p className="mt-1 text-xs text-ink-500">
          Review cycle {cycle ?? "—"}
        </p>
        {rejection ? <ApprovalFeedbackCallout feedback={rejection} /> : null}
      </aside>
    );
  }

  const completed = progressItems.filter(
    (step) => step.status === "APPROVED",
  ).length;
  const total = progressItems.length;
  const isComplete = total > 0 && completed === total;
  const progressPercent =
    total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;

  return (
    <aside className="h-fit rounded-xl border border-ink-200 bg-white p-5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink-800">Approvals</h2>
        {total > 0 ? (
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
              isComplete
                ? "bg-success-50 text-success-700"
                : "bg-ink-100 text-ink-700"
            }`}
          >
            {completed} of {total}
          </span>
        ) : null}
      </div>

      <p className="mt-1 text-xs text-ink-500">
        Review cycle {cycle ?? "—"}
        {detail.reviewCase?.recrawlReset
          ? " · auto-reverted"
          : allCurrentCancelled
            ? " · sent back"
            : ""}
      </p>

      {total > 0 ? (
        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              isComplete ? "bg-success-700" : "bg-brand"
            }`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      ) : null}

      {detail.reviewCase?.recrawlReset ? <RecrawlResetNotice /> : null}

      <ApprovalFeedbackList items={feedbackItems} />

      {!allCurrentCancelled && progressItems.length > 0 ? (
        <>
          <ul className="mt-4 divide-y divide-ink-100">
            {progressItems.map((step) => {
              const isApproved = step.status === "APPROVED";
              const isRejected = step.status === "REJECTED";
              const isCancelled = step.status === "CANCELLED";

              return (
                <li
                  key={step.id}
                  className="flex items-start justify-between gap-3 py-3 first:pt-1 last:pb-0"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ${
                        isApproved
                          ? "bg-success-50 text-success-700"
                          : isRejected
                            ? "bg-error-50 text-error-700"
                            : isCancelled
                              ? "bg-attention-50 text-attention-700"
                              : "bg-ink-100 text-ink-500"
                      }`}
                    >
                      {isApproved ? (
                        <CheckCircle2 className="size-3.5" />
                      ) : isRejected ? (
                        <XCircle className="size-3.5" />
                      ) : isCancelled ? (
                        <RotateCcw className="size-3.5" />
                      ) : (
                        <Clock className="size-3.5" />
                      )}
                    </div>

                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink-800 leading-tight">
                        {step.name}
                      </p>
                      {isApproved && step.decidedByName ? (
                        <p className="mt-0.5 text-xs text-ink-600">
                          Approved by{" "}
                          <span className="font-medium text-ink-800">
                            {step.decidedByName}
                          </span>
                        </p>
                      ) : null}
                      {isRejected && step.decidedByName ? (
                        <p className="mt-0.5 text-xs text-error-700">
                          Rejected by{" "}
                          <span className="font-medium text-ink-800">
                            {step.decidedByName}
                          </span>
                        </p>
                      ) : null}
                    </div>
                  </div>

                  {!isApproved ? (
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium leading-none ${
                        isRejected
                          ? "bg-error-50 text-error-700"
                          : isCancelled
                            ? "bg-attention-50 text-attention-700"
                            : "bg-warning-50 text-warning-700"
                      }`}
                    >
                      {isRejected
                        ? "Rejected"
                        : isCancelled
                          ? "Changes requested"
                          : "Pending"}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>

          <div className="mt-4 border-t border-ink-100 pt-3">
            <p className="text-xs text-ink-500 flex items-center gap-1.5">
              {isComplete ? (
                <>
                  <CheckCircle2 className="size-3.5 text-success-700 shrink-0" />
                  <span>
                    All {total} approvals granted — ready for publishing.
                  </span>
                </>
              ) : (
                <>
                  <Clock className="size-3.5 text-ink-400 shrink-0" />
                  <span>Publishes once all {total} approvals are granted.</span>
                </>
              )}
            </p>
          </div>
        </>
      ) : null}
    </aside>
  );
}
