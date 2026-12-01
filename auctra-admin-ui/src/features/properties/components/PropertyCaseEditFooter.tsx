"use client";

import { useState } from "react";
import { Check, AlertTriangle } from "lucide-react";
import { RecordActionFooter } from "@/components/layout/RecordActionFooter";
import { Button } from "@/components/ui/button";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";

/** Sticky bottom bar for Properties case edit — Save is always visible here. */
export function PropertyCaseEditFooter() {
  const {
    pending,
    blockingCount,
    missingRequired,
    canDecide,
    editMode,
    waitingOnGroup,
    pendingStepName,
    save,
    approve,
    superAdmin,
    cancelEdit,
  } = useReviewDraft();

  const [showSuperAdminAlert, setShowSuperAdminAlert] = useState(false);

  if (!editMode) {
    return null;
  }

  const openBlocking = blockingCount + Object.keys(missingRequired).length;
  const approveDisabled =
    pending !== null || openBlocking > 0 || !canDecide || Boolean(waitingOnGroup);

  return (
    <>
    <RecordActionFooter
      status={
        waitingOnGroup
          ? `Waiting on ${waitingOnGroup}`
          : openBlocking > 0
            ? `Fix ${openBlocking} blocking issue${openBlocking === 1 ? "" : "s"} to approve`
            : pendingStepName
              ? `Editing · ${pendingStepName}`
              : "Editing property"
      }
      tone={waitingOnGroup ? "muted" : openBlocking > 0 ? "danger" : "default"}
      description="Stay on page · still awaiting approval until you approve your step."
    >
          <Button
            type="button"
            variant="outline"
            disabled={pending !== null}
            onClick={() => void cancelEdit()}
            className="shrink-0 text-sm font-medium text-ink-700"
          >
            Cancel edit
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={pending !== null}
            onClick={() => void save()}
            className="shrink-0 text-sm font-medium text-ink-700"
          >
            {pending === "save" ? "Saving…" : "Save"}
          </Button>
          {canDecide ? (
            <Button
              type="button"
              disabled={approveDisabled}
              onClick={() => {
                if (superAdmin) {
                  setShowSuperAdminAlert(true);
                } else {
                  void approve();
                }
              }}
              className="shrink-0 gap-1.5 bg-brand text-white hover:bg-brand/90"
            >
              <Check className="size-4" />
              {pending === "approve" ? "Approving…" : "Save & approve"}
            </Button>
          ) : null}
    </RecordActionFooter>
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
                  As a super admin, do you want to approve all remaining steps?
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
                  void approve();
                }}
              >
                Approve all
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
