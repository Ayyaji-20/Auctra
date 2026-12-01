import {
  ApprovalFeedbackList,
  approvalFeedbackItems,
} from "@/features/review/components/ReviewApprovalPanel";
import { isApprovalReturned } from "@/features/approval/lib/returned-approval";
import { CheckCircle2, Clock, XCircle, RotateCcw, Shield } from "lucide-react";
import { formatApproverGroupName } from "@/features/review/lib/paired-approval";
import type { ReviewCaseApprovalWorkspace } from "@/lib/api/types/approval";

type WorkspaceSignoffsSidebarProps = {
  workspace: ReviewCaseApprovalWorkspace;
  showNotices?: boolean;
};

/** Approval sign-offs sidebar for the paired workspace. */
export function WorkspaceSignoffsSidebar({
  workspace,
  showNotices = true,
}: WorkspaceSignoffsSidebarProps) {
  const { signoffs, subjects } = workspace.workspace;
  const { current, completed, total } = signoffs;

  const displaySteps = current;
  const displayTotal = total;
  const displayCompleted = completed;

  const progressPercent =
    displayTotal > 0
      ? Math.min(100, Math.round((displayCompleted / displayTotal) * 100))
      : 0;
  const isComplete = displayTotal > 0 && displayCompleted === displayTotal;

  const propRetained = subjects.property.approvalRetained;
  const auctionRetained = subjects.auction.approvalRetained;
  const returned = isApprovalReturned(workspace);

  // A sent-back round has ended and cannot be approved: show only the feedback.
  if (returned && !showNotices) return null;
  if (returned) {
    const items = approvalFeedbackItems(workspace.approval);
    return items.length ? (
      <div className="h-fit min-w-0 space-y-3 lg:sticky lg:top-6">
        <ApprovalFeedbackList items={items} />
      </div>
    ) : null;
  }

  return (
    <div className="h-fit min-w-0 space-y-3 lg:sticky lg:top-6">
      <aside className="rounded-xl border border-ink-200 bg-white p-4 shadow-xs sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink-800">Approvals</h2>
          {displayTotal > 0 && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                isComplete
                  ? "bg-success-50 text-success-700"
                  : "bg-ink-100 text-ink-700"
              }`}
            >
              {displayCompleted} of {displayTotal}
            </span>
          )}
        </div>

        <p className="mt-1 text-xs text-ink-500">
          {workspace.workspace.cycle > 0
            ? `Review cycle ${workspace.workspace.cycle}`
            : "Not submitted"}
        </p>

        {displayTotal > 0 && (
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                isComplete ? "bg-success-700" : "bg-brand"
              }`}
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        )}

        {(propRetained || auctionRetained) && (
          <div className="mt-3 rounded-lg border border-success-100 bg-success-25 p-2.5">
            <p className="flex items-center gap-1.5 text-xs font-medium text-success-700">
              <Shield className="size-3.5 shrink-0" />
              Retained approvals
            </p>
            <p className="mt-1 text-xs text-ink-700">
              {[
                propRetained ? "property" : null,
                auctionRetained ? "auction" : null,
              ]
                .filter(Boolean)
                .join(" and ")}{" "}
              approval already on record.
            </p>
          </div>
        )}

        {displaySteps.length === 0 ? (
          <p className="mt-4 text-sm text-ink-500">
            No approval steps recorded.
          </p>
        ) : null}
        {displaySteps.length > 0 && (
          <ul className="mt-4 divide-y divide-ink-100">
            {displaySteps.map((step) => {
              const isApproved = step.status === "APPROVED";
              const isRejected = step.status === "REJECTED";
              const isCancelled = step.status === "CANCELLED";
              const stale = !step.matchesCurrentSubjects && isApproved;
              const decidedByName = step.decidedByName;

              return (
                <li
                  key={step.id}
                  className="flex items-start justify-between gap-3 py-3 first:pt-1 last:pb-0"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ${
                        isApproved && !stale
                          ? "bg-success-50 text-success-700"
                          : isRejected
                            ? "bg-error-50 text-error-700"
                            : isCancelled
                              ? "bg-attention-50 text-attention-700"
                              : "bg-ink-100 text-ink-500"
                      }`}
                    >
                      {isApproved && !stale ? (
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
                        {formatApproverGroupName(step.name)}
                      </p>
                      {isApproved && decidedByName && !stale && (
                        <p className="mt-0.5 text-xs text-ink-600">
                          Approved by{" "}
                          <span className="font-medium text-ink-800">
                            {decidedByName}
                          </span>
                        </p>
                      )}
                      {stale && (
                        <p className="mt-0.5 text-xs text-warning-700">
                          Approved on previous version
                        </p>
                      )}
                    </div>
                  </div>

                  {!isApproved || stale ? (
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
                          ? "Round ended"
                          : stale
                            ? "Stale"
                            : "Pending"}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {displayTotal > 0 && (
          <div className="mt-4 border-t border-ink-100 pt-3">
            <p className="flex items-center gap-1.5 text-xs text-ink-500">
              {isComplete ? (
                <>
                  <CheckCircle2 className="size-3.5 shrink-0 text-success-700" />
                  All {displayTotal} sign-offs recorded. Publication is
                  separate.
                </>
              ) : (
                <>
                  <Clock className="size-3.5 shrink-0 text-ink-400" />
                  Requires all {displayTotal} approvals before a separate
                  Publish action.
                </>
              )}
            </p>
          </div>
        )}
      </aside>
    </div>
  );
}
