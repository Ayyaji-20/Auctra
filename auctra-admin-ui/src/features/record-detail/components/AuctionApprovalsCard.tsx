"use client";

import { CheckCircle2, Clock, RotateCcw, XCircle } from "lucide-react";
import {
  ApprovalFeedbackList,
} from "@/features/review/components/ReviewApprovalPanel";
import type {
  AuctionDetailModel,
} from "@/features/record-detail/lib/auction-detail-model";
import {
  approvalHint,
  approvalStatusLabel,
  approvalTone,
} from "@/features/record-detail/lib/auction-approvals";

export function AuctionApprovalsCard({
  model,
  showFooter = true,
  showFeedback = true,
}: {
  model: AuctionDetailModel;
  showFooter?: boolean;
  showFeedback?: boolean;
}) {
  if (!showFeedback && model.approvalOutcome) return null;
  // Rejected or sent back: the groups were never asked, so show only who
  // decided and why — no per-group rows, progress bar or publish footer.
  if (model.approvalOutcome && model.feedbackItems.length > 0) {
    const items =
      model.approvalOutcome === "rejected"
        ? model.feedbackItems.filter((item) => item.kind === "REJECTED")
        : model.feedbackItems;
    return (
      <section className="rounded-xl border border-ink-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-ink-800">
          {model.approvalOutcome === "rejected" ? "Rejection" : "Approvals"}
        </h2>
        <ApprovalFeedbackList
          items={items.length ? items : model.feedbackItems}
        />
      </section>
    );
  }

  if (model.approvalTotal === 0) {
    return (
      <section className="rounded-xl border border-ink-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-ink-800">Approvals</h2>
        <p className="mt-3 text-sm text-ink-500">
          No approval steps required.
        </p>
      </section>
    );
  }

  const isComplete =
    model.approvalTotal > 0 && model.approvalCompleted === model.approvalTotal;
  const progressPercent = Math.min(
    100,
    Math.round((model.approvalCompleted / model.approvalTotal) * 100),
  );

  return (
    <section className="rounded-xl border border-ink-200 bg-white p-5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink-800">Approvals</h2>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
            isComplete
              ? "bg-success-50 text-success-700"
              : "bg-ink-100 text-ink-700"
          }`}
        >
          {model.approvalCompleted} of {model.approvalTotal}
        </span>
      </div>

      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
        <div
          className={`h-full rounded-full transition-all duration-300 ${
            isComplete ? "bg-success-700" : "bg-brand"
          }`}
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      <ul className="mt-4 divide-y divide-ink-100">
        {model.approvalSteps.map((step, idx) => {
          const tone = approvalTone(step.status);
          const label = approvalStatusLabel(step.name, step.status);
          const hint = approvalHint(
            step.name,
            step.status,
            step.decidedAt,
            model.propertyReference,
          );

          return (
            <li
              key={`${step.name}-${step.status}-${idx}`}
              className="flex items-start justify-between gap-3 py-3 first:pt-1 last:pb-0"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <div
                  className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ${
                    tone === "approved"
                      ? "bg-success-50 text-success-700"
                      : tone === "rejected"
                        ? "bg-error-50 text-error-700"
                        : tone === "changes_requested"
                          ? "bg-attention-50 text-attention-700"
                          : "bg-ink-100 text-ink-500"
                  }`}
                >
                  {tone === "approved" ? (
                    <CheckCircle2 className="size-3.5" />
                  ) : tone === "rejected" ? (
                    <XCircle className="size-3.5" />
                  ) : tone === "changes_requested" ? (
                    <RotateCcw className="size-3.5" />
                  ) : (
                    <Clock className="size-3.5" />
                  )}
                </div>

                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink-800 leading-tight">
                    {step.name}
                  </p>
                  {hint ? (
                    <p className="mt-0.5 text-xs text-ink-500 leading-normal">
                      {hint}
                    </p>
                  ) : null}
                  {step.status === "APPROVED" && step.decidedByName ? (
                    <p className="mt-0.5 text-xs text-ink-600">
                      Approved by{" "}
                      <span className="font-medium text-ink-800">
                        {step.decidedByName}
                      </span>
                    </p>
                  ) : null}
                  {step.status === "REJECTED" && step.decidedByName ? (
                    <p className="mt-0.5 text-xs text-error-700">
                      Rejected by{" "}
                      <span className="font-medium text-ink-800">
                        {step.decidedByName}
                      </span>
                    </p>
                  ) : null}
                </div>
              </div>

              {tone !== "approved" ? (
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium leading-none ${
                    tone === "rejected"
                      ? "bg-error-50 text-error-700"
                      : tone === "changes_requested"
                        ? "bg-attention-50 text-attention-700"
                        : "bg-warning-50 text-warning-700"
                  }`}
                >
                  {label}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>

      {showFooter ? (
        <div className="mt-4 border-t border-ink-100 pt-3">
          <p className="text-xs text-ink-500 flex items-center gap-1.5">
            {isComplete ? (
              <>
                <CheckCircle2 className="size-3.5 text-success-700 shrink-0" />
                <span>
                  All {model.approvalTotal} approvals granted — ready for
                  publishing.
                </span>
              </>
            ) : (
              <>
                <Clock className="size-3.5 text-ink-400 shrink-0" />
                <span>
                  Publishes once all {model.approvalTotal} approvals are
                  granted.
                </span>
              </>
            )}
          </p>
        </div>
      ) : null}
    </section>
  );
}
