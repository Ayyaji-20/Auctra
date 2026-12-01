"use client";

import { Check } from "lucide-react";
import { RecordActionFooter } from "@/components/layout/RecordActionFooter";
import { Button } from "@/components/ui/button";
import { RejectDialog } from "@/features/review/components/RejectDialog";
import { RequestChangesDialog } from "@/features/review/components/RequestChangesDialog";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import { rejectReasonOptions } from "@/lib/reference-data";

/** Bottom action bar for steward review and approver approval workspace. */
export function ReviewDraftFooter() {
  const {
    pending,
    blockingCount,
    missingRequired,
    reviewCaseId,
    recordCode,
    caseVersion,
    groupId,
    canSave,
    canSubmit,
    canDecide,
    approvalWorkspace,
    editMode,
    waitingOnGroup,
    pendingStepName,
    exitHref,
    rejectExitHref,
    enterEditMode,
    cancelEdit,
    save,
    referenceData,
    submit,
    approve,
    caseStatus,
  } = useReviewDraft();
  const showReject = canSubmit || canDecide;
  const showPrimary = canSubmit || canDecide;
  const missingCount = Object.keys(missingRequired).length;
  const openBlocking = blockingCount + missingCount;
  const approveDisabled = pending !== null || openBlocking > 0;
  const ready = openBlocking === 0;

  if (!canSubmit && !canDecide && !canSave) {
    return null;
  }

  const statusLine = waitingOnGroup
    ? `Waiting on ${waitingOnGroup}`
    : openBlocking > 0
      ? `Fix ${openBlocking} blocking issue${openBlocking === 1 ? "" : "s"} to approve`
      : approvalWorkspace && pendingStepName
        ? `Awaiting your approval · ${pendingStepName}`
        : "Ready to approve";

  const helpLine = approvalWorkspace
    ? "Approving advances the workflow. Publishing is a separate step."
    : canDecide
      ? "Approving advances the workflow. Publishing is a separate step."
      : "Submit sends this case to Properties → Awaiting approval for sign-off.";

  const primaryLabel = canDecide
    ? editMode
      ? pending === "approve"
        ? "Approving…"
        : "Save & approve"
      : pending === "approve"
        ? "Approving…"
        : "Approve"
    : pending === "submit"
      ? "Submitting…"
      : "Submit for approval";

  if (caseStatus==="REJECTED"){
    return null;
  }

  return (
    <RecordActionFooter
      status={statusLine}
      tone={waitingOnGroup ? "muted" : ready ? "default" : "danger"}
      description={helpLine}
    >
          {approvalWorkspace && canDecide && !editMode ? (
            <button
              type="button"
              disabled={pending !== null}
              onClick={enterEditMode}
              className="text-sm font-medium text-ink-700 underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            >
              Edit listing
            </button>
          ) : null}
          {approvalWorkspace && editMode ? (
            <button
              type="button"
              disabled={pending !== null}
              onClick={cancelEdit}
              className="text-sm font-medium text-ink-700 underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            >
              Cancel edit
            </button>
          ) : null}
          {canSave && (!approvalWorkspace || editMode) ? (
            <button
              type="button"
              disabled={pending !== null}
              onClick={() => void save()}
              className="text-sm font-medium text-ink-700 underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            >
              {approvalWorkspace ? "Save" : "Save for later"}
            </button>
          ) : null}
          {showReject ? (
            <RejectDialog
              reviewCaseId={reviewCaseId}
              recordCode={recordCode}
              version={caseVersion}
              groupId={groupId}
              disabled={pending !== null}
              exitHref={rejectExitHref}
              reasonOptions={rejectReasonOptions(referenceData)}
              className="text-sm font-medium text-danger underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            />
          ) : null}
          {canDecide ? (
            <RequestChangesDialog
              reviewCaseId={reviewCaseId}
              recordCode={recordCode}
              version={caseVersion}
              groupId={groupId}
              disabled={pending !== null}
              exitHref={exitHref}
            />
          ) : null}
          {showPrimary && canDecide ? (
            <Button
              type="button"
              disabled={approveDisabled}
              onClick={() => void approve()}
            >
              <Check />
              {primaryLabel}
            </Button>
          ) : null}
          {canSubmit ? (
            <Button
              type="button"
              disabled={approveDisabled}
              onClick={() => void submit()}
            >
              <Check />
              {primaryLabel}
            </Button>
          ) : null}
    </RecordActionFooter>
  );
}
