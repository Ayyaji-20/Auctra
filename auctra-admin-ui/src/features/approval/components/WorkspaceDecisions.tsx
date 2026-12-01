"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  decideSubjectAction,
  requestLegacyResubmissionAction,
} from "@/features/approval/actions";
import { pairDecisionBody } from "@/features/review/lib/paired-approval";
import { STALE_RELOADED, friendlyNotice } from "@/lib/ui/friendly-notice";
import { useToastStore } from "@/stores/toast-store";
import { hideSavingOverlay, showSavingOverlay } from "@/stores/ui-store";
import { useQueueBadges } from "@/hooks/useQueueBadges";
import type {
  ReviewCaseApprovalWorkspace,
  ReviewSubjectKind,
} from "@/lib/api/types/approval";

type WorkspaceDecisionsProps = {
  workspace: ReviewCaseApprovalWorkspace;
  /** Group the actor is recording their sign-off for. Undefined if unambiguous. */
  eligibleGroupId?: string;
  onExit: () => void;
};

type SubjectDecisionDialogProps = WorkspaceDecisionsProps & {
  subjectKind: ReviewSubjectKind;
  decision: "REQUEST_CHANGES" | "REJECT";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  legacy?: boolean;
};

export function SubjectDecisionDialog({
  workspace,
  eligibleGroupId,
  onExit,
  subjectKind,
  decision,
  open,
  onOpenChange,
  legacy = false,
}: SubjectDecisionDialogProps) {
  const { refreshBadges } = useQueueBadges();
  const pushToast = useToastStore((s) => s.push);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const subjectLabel = subjectKind === "PROPERTY" ? "property" : "auction";
  const decisionLabel =
    decision === "REQUEST_CHANGES" ? "Request changes" : "Reject";
  const progressLabel =
    decision === "REQUEST_CHANGES" ? "Requesting changes…" : "Rejecting…";

  async function handleSubmit() {
    const reasonNote = note.trim();
    const actions = workspace.workspace.actions;
    const eligible = legacy
      ? decision === "REQUEST_CHANGES" &&
        workspace.workspace.signoffs.eligibleGroupIds.length > 0
      : subjectKind === "PROPERTY"
        ? decision === "REJECT"
          ? actions.rejectPropertyAndAuction.eligible
          : actions.requestPropertyChanges.eligible
        : decision === "REJECT"
          ? actions.rejectAuction.eligible
          : actions.requestAuctionChanges.eligible;
    if (!eligible || pending) {
      setError("You can't take this action on this listing right now.");
      return;
    }
    if (!reasonNote || reasonNote.length > 500) {
      setError("Add a reason, up to 500 characters.");
      return;
    }
    setPending(true);
    setError(null);
    showSavingOverlay(progressLabel);
    try {
      const result = legacy
        ? await requestLegacyResubmissionAction(workspace.reviewCase.id, {
            version: workspace.workspace.caseVersion,
            groupId: eligibleGroupId,
            reasonNote,
          })
        : await decideSubjectAction(workspace.reviewCase.id, {
            ...pairDecisionBody(workspace, eligibleGroupId),
            subjectKind,
            decision,
            reasonNote,
          });
      setPending(false);
      if (!result.ok) {
        hideSavingOverlay();
        if (result.stale) {
          setError(STALE_RELOADED);
          router.refresh();
          return;
        }
        setError(friendlyNotice(result.message));
        return;
      }
      onOpenChange(false);
      setNote("");
      const verb =
        decision === "REQUEST_CHANGES"
          ? "Sent back for changes."
          : subjectKind === "AUCTION"
            ? "Auction rejected."
            : "Property and auction rejected.";
      pushToast(verb, "success");
      void refreshBadges();
      onExit();
    } catch (caught) {
      hideSavingOverlay();
      // pairDecisionBody throws a readable message when the round can't be decided here.
      setError(
        friendlyNotice(
          caught instanceof Error && caught.message
            ? caught.message
            : "Couldn't save this decision. Reload the page, then try again.",
        ),
      );
    } finally {
      setPending(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/40 p-4">
      <div
        role="dialog"
        aria-labelledby="subject-decision-title"
        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
      >
        <h2
          id="subject-decision-title"
          className="text-lg font-semibold text-ink-800"
        >
          {decisionLabel === "Reject"
            ? `Reject ${subjectLabel}?`
            : `Request changes — ${subjectLabel}`}
        </h2>
        <p className="mt-2 text-sm text-ink-500">
          {legacy
            ? "This older round will return to data entry for resubmission using paired review."
            : decision === "REJECT"
              ? subjectKind === "PROPERTY"
                ? "Rejecting the property also rejects the paired auction."
                : "Rejecting the auction also rejects the paired property."
              : subjectKind === "PROPERTY"
                ? "Property returned to data entry. Auction decision is unchanged."
                : "Auction returned to data entry. Property is not implicitly approved."}
        </p>
        <div className="mt-4">
          <label
            htmlFor="subject-decision-note"
            className="text-sm font-medium text-ink-700"
          >
            Reason <span className="text-error-700">*</span>
          </label>
          <textarea
            id="subject-decision-note"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="mt-1.5 min-h-20 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm text-ink-800 outline-none focus:border-brand focus:ring-1 focus:ring-brand"
            placeholder="Describe what needs to be fixed or why this is being rejected."
          />
        </div>
        {error ? <p className="mt-3 text-sm text-error-700">{error}</p> : null}
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              onOpenChange(false);
              setNote("");
              setError(null);
            }}
            className="inline-flex h-9 items-center rounded-lg border border-ink-300 bg-white px-4 text-sm font-medium text-ink-700 hover:bg-ink-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => void handleSubmit()}
            className={`inline-flex h-9 items-center rounded-lg px-4 text-sm font-semibold text-white disabled:opacity-50 ${
              decision === "REJECT"
                ? "bg-reject hover:bg-reject-hover"
                : "bg-brand hover:bg-brand-active"
            }`}
          >
            {pending
              ? progressLabel
              : decision === "REQUEST_CHANGES"
                ? "Request changes"
                : "Reject"}
          </button>
        </div>
      </div>
    </div>
  );
}
