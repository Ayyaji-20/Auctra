"use client";

import { useState } from "react";
import { Check, ChevronDown, RotateCcw, X, AlertTriangle } from "lucide-react";
import { recordHeaderMenuPanel } from "@/features/catalogue/lib/property-detail-header";
import { Button } from "@/components/ui/button";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";

function MenuItem({
  label,
  hint,
  icon,
  disabled,
  destructive,
  onClick,
}: {
  label: string;
  hint?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
  destructive?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-ink-50 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {icon ? (
        <span className="mt-0.5 shrink-0 text-ink-500">{icon}</span>
      ) : null}
      <span className="min-w-0">
        <span
          className={
            destructive
              ? "block text-sm font-medium text-error-700"
              : "block text-sm font-medium text-ink-700"
          }
        >
          {label}
        </span>
        {hint ? (
          <span className="mt-0.5 block text-xs text-ink-500">{hint}</span>
        ) : null}
      </span>
    </button>
  );
}

type PropertyCaseActionsMenuProps = {
  onRejectOpen: () => void;
  onRequestOpen: () => void;
};

/** Property detail Actions menu — approval only (no duplicate header buttons). */
export function PropertyCaseActionsMenu({
  onRejectOpen,
  onRequestOpen,
}: PropertyCaseActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const {
    pending,
    blockingCount,
    missingRequired,
    canDecide,
    canSubmit,
    editMode,
    waitingOnGroup,
    pendingStepName,
    approve,
    superAdmin,
  } = useReviewDraft();

  const [showSuperAdminAlert, setShowSuperAdminAlert] = useState(false);

  const openBlocking =
    blockingCount + Object.keys(missingRequired).length;
  const approveDisabled = pending !== null || openBlocking > 0 || !canDecide;

  function closeMenu() {
    setOpen(false);
  }

  return (
    <div className="relative">
      <Button
        type="button"
        className="gap-1.5 bg-brand text-white hover:bg-brand/90"
        onClick={() => setOpen((current) => !current)}
      >
        Actions
        <ChevronDown className="size-4" />
      </Button>
      {open ? (
        <>
          <button
            type="button"
            className="fixed inset-0 z-10 cursor-default"
            aria-label="Close actions menu"
            onClick={() => setOpen(false)}
          />
          <div className={`${recordHeaderMenuPanel} w-72 py-2`}>
            {canDecide || canSubmit ? (
              <>
                <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-400">
                  Approval
                </p>
                {canDecide && !editMode ? (
                  <MenuItem
                    label={superAdmin ? "Approve property as Superadmin" : "Approve property"}
                    hint={
                      superAdmin
                        ? "Approve all pending approvals"
                        : pendingStepName
                          ? `Your step · ${pendingStepName}`
                          : "Data correctness and legal"
                    }
                    icon={<Check className="size-4" />}
                    disabled={approveDisabled}
                    onClick={() => {
                      if (superAdmin) {
                        setShowSuperAdminAlert(true);
                      } else {
                        closeMenu();
                        void approve();
                      }
                    }}
                  />
                ) : null}
                {canDecide && editMode ? (
                  <MenuItem
                    label={superAdmin ? "Save & approve as superadmin" : "Save & approve"}
                    hint={
                      superAdmin
                        ? "Save edits and bypass workflow"
                        : "Save edits, then approve your step"
                    }
                    icon={<Check className="size-4" />}
                    disabled={approveDisabled}
                    onClick={() => {
                      if (superAdmin) {
                        setShowSuperAdminAlert(true);
                      } else {
                        closeMenu();
                        void approve();
                      }
                    }}
                  />
                ) : null}
                {canDecide ? (
                  <MenuItem
                    label="Request changes"
                    hint="Send back to data entry"
                    icon={<RotateCcw className="size-4" />}
                    disabled={pending !== null}
                    onClick={() => {
                      closeMenu();
                      onRequestOpen();
                    }}
                  />
                ) : null}
                {canDecide || canSubmit ? (
                  <MenuItem
                    label="Reject property"
                    hint="Rejected records never go live"
                    icon={<X className="size-4" />}
                    destructive
                    disabled={pending !== null}
                    onClick={() => {
                      closeMenu();
                      onRejectOpen();
                    }}
                  />
                ) : null}
              </>
            ) : null}

            {waitingOnGroup ? (
              <p className="mx-3 mt-2 rounded-lg bg-ink-50 px-3 py-2 text-xs text-ink-500">
                Waiting on {waitingOnGroup} before you can approve.
              </p>
            ) : openBlocking > 0 && canDecide ? (
              <p className="mx-3 mt-2 rounded-lg bg-danger-surface px-3 py-2 text-xs text-error-700">
                Fix {openBlocking} blocking issue
                {openBlocking === 1 ? "" : "s"} to approve.
              </p>
            ) : null}
          </div>
        </>
      ) : null}
      {showSuperAdminAlert && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-ink-900/50 px-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
            <div className="flex gap-4">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-600">
                <AlertTriangle className="size-5" />
              </div>
              <div>
                <h3 className="text-lg font-semibold text-ink-800">Approve all steps?</h3>
                <p className="mt-2 text-sm text-ink-600">
                 Do you want to approve all remaining steps as a Super Admin?
                </p>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <Button
                type="button"
                className="bg-white text-ink-700 border border-ink-300 hover:bg-ink-50"
                onClick={() => setShowSuperAdminAlert(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-brand text-white hover:bg-brand/90"
                onClick={() => {
                  setShowSuperAdminAlert(false);
                  closeMenu();
                  void approve();
                }}
              >
                Approve all
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
