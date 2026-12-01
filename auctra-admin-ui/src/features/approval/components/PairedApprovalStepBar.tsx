"use client";

import type { ApprovalWizardStep } from "@/features/review/lib/paired-draft";

type PairedApprovalStepBarProps = {
  step: ApprovalWizardStep;
  disabled?: boolean;
  onStepChange?: (step: ApprovalWizardStep) => void;
};

// Show the current review step without implying a saved approval.
export function PairedApprovalStepBar({
  step,
  onStepChange,
  disabled = false,
}: PairedApprovalStepBarProps) {
  const isAuction = step === "auction";

  return (
    <div
      role="group"
      aria-label="Review steps"
      className="flex items-center gap-3 text-sm sm:gap-4 sm:text-base"
    >
      {isAuction ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onStepChange?.("property")}
          className="group flex items-center gap-2 sm:gap-3 transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-4 disabled:opacity-50"
          title="Return to property review"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-ink-300 bg-white text-ink-500">
            1
          </span>
          <span className="font-medium text-ink-700 group-hover:text-ink-900">
            Property
          </span>
        </button>
      ) : (
        <div className="flex items-center gap-2 sm:gap-3" aria-current="step">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-bold text-white">
            1
          </span>
          <span className="font-semibold text-ink-900">
            <span className="sr-only">Step 1 of 2 — </span>Property
          </span>
        </div>
      )}

      <div className="h-px w-8 shrink-0 sm:w-16 bg-ink-300" />

      {isAuction ? (
        <div className="flex items-center gap-2 sm:gap-3" aria-current="step">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-bold text-white">
            2
          </span>
          <span className="font-semibold text-ink-900">
            <span className="sr-only">Step 2 of 2 — </span>Auction
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2 sm:gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-ink-300 bg-white text-sm font-medium text-ink-500">
            2
          </span>
          <span className="font-medium text-ink-500">Auction</span>
        </div>
      )}
    </div>
  );
}
