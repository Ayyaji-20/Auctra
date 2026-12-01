"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, ArrowRight, Info } from "lucide-react";
import { RecordActionFooter } from "@/components/layout/RecordActionFooter";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import { Button } from "@/components/ui/button";
import { approvePairAction } from "@/features/approval/actions";
import { useQueueBadges } from "@/hooks/useQueueBadges";
import { useToastStore } from "@/stores/toast-store";
import { hideSavingOverlay, showSavingOverlay } from "@/stores/ui-store";
import { STALE_RELOADED } from "@/lib/ui/friendly-notice";
import type { ReviewCaseApprovalWorkspace } from "@/lib/api/types/approval";
import { pairDecisionBody } from "@/features/review/lib/paired-approval";
import {
  isSubjectReturned,
} from "@/features/approval/lib/returned-approval";

// Three equal actions on the first row. The main action fills the next row
// until a large screen can hold all four beside the sidebar.
const secondaryButtonClass =
  "h-auto min-h-9 w-full min-w-0 shrink whitespace-normal px-1 py-2 text-center text-xs leading-tight border-ink-300 bg-white text-ink-700 hover:bg-ink-50 disabled:opacity-50 xl:h-10 xl:w-auto xl:min-w-32 xl:shrink-0 xl:whitespace-nowrap xl:px-5 xl:py-0 xl:text-left xl:text-sm";
const dangerButtonClass =
  "h-auto min-h-9 w-full min-w-0 shrink whitespace-normal px-1 py-2 text-center text-xs leading-tight border-error-200 bg-white text-error-600 hover:bg-error-50 hover:text-error-700 disabled:opacity-50 xl:h-10 xl:w-auto xl:shrink-0 xl:whitespace-nowrap xl:px-5 xl:py-0 xl:text-left xl:text-sm";
const primaryButtonClass =
  "h-10 w-full min-w-0 shrink gap-1.5 whitespace-normal bg-brand px-4 text-sm text-white hover:bg-brand-active disabled:opacity-50 xl:w-auto xl:shrink-0 xl:whitespace-nowrap xl:px-5";

const actionsLayoutClass =
  "flex w-full min-w-0 flex-col gap-2 xl:flex-row xl:items-center xl:justify-between xl:gap-6";
const secondaryRowClass =
  "grid w-full min-w-0 grid-cols-3 gap-1.5 sm:gap-2 xl:flex xl:w-auto xl:flex-wrap xl:items-center xl:gap-3";

type PropertyStepFooterProps = {
  workspace: ReviewCaseApprovalWorkspace;
  onContinue: () => void;
  onExit: () => void;
  onRequestChanges: () => void;
  onReject: () => void;
};

/** Pinned action bar for step 1 (property). */
export function PropertyStepFooter({
  workspace,
  onContinue,
  onExit,
  onRequestChanges,
  onReject,
}: PropertyStepFooterProps) {
  const { editMode, pending } = useReviewDraft();
  if (editMode) return null;

  const subjectReturned = isSubjectReturned(workspace, "PROPERTY");
  const busy = pending !== null;

  return (
    <RecordActionFooter
      rowFrom="xl"
      status={
        <span className="flex min-w-0 items-start gap-1.5 font-normal text-ink-500">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">Continue does not save an approval.</span>
        </span>
      }
      tone="muted"
    >
      <div className={actionsLayoutClass}>
        <div className={secondaryRowClass}>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onExit}
            className={secondaryButtonClass}
          >
            Review later
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={
              busy ||
              subjectReturned ||
              !workspace.workspace.actions.requestPropertyChanges.eligible
            }
            onClick={onRequestChanges}
            className={secondaryButtonClass}
          >
            Request changes
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={
              busy ||
              subjectReturned ||
              !workspace.workspace.actions.rejectPropertyAndAuction.eligible
            }
            onClick={onReject}
            className={dangerButtonClass}
          >
            Reject property
          </Button>
        </div>
        <Button
          type="button"
          disabled={busy}
          onClick={onContinue}
          className={primaryButtonClass}
        >
          Continue to auction
          <ArrowRight className="size-3.5" />
        </Button>
      </div>
    </RecordActionFooter>
  );
}

type AuctionStepFooterProps = {
  workspace: ReviewCaseApprovalWorkspace;
  superAdmin: boolean;
  eligibleGId?: string;
  onBack: () => void;
  onRequestChanges: () => void;
  onReject: () => void;
  onComplete: () => Promise<void>;
};

/** Pinned action bar for step 2 (auction), including the approve flow. */
export function AuctionStepFooter({
  workspace,
  superAdmin,
  eligibleGId,
  onBack,
  onRequestChanges,
  onReject,
  onComplete,
}: AuctionStepFooterProps) {
  const router = useRouter();
  const pushToast = useToastStore((state) => state.push);
  const { refreshBadges } = useQueueBadges();
  const { editMode, pending: draftPending } = useReviewDraft();
  const [submitting, setSubmitting] = useState(false);
  const [confirmSuperAdmin, setConfirmSuperAdmin] = useState(false);

  if (editMode) return null;

  const auctionReturned = isSubjectReturned(workspace, "AUCTION");
  const canApprove = workspace.workspace.actions.approvePair.eligible;
  const hasSubjectIds =
    Boolean(workspace.workspace.subjects.property?.id) &&
    Boolean(workspace.workspace.subjects.auction?.id);
  const busy = draftPending !== null || submitting;

  async function handleApprove() {
    if (draftPending !== null || submitting) return;
    if (!canApprove || !hasSubjectIds) {
      pushToast("This listing isn't ready to approve yet.", "error");
      return;
    }
    setSubmitting(true);
    setConfirmSuperAdmin(false);
    showSavingOverlay("Approving…");
    try {
      const body = pairDecisionBody(workspace, eligibleGId);
      // Stays disabled until onComplete has moved on, so a second click can't resend.
      const result = await approvePairAction(workspace.reviewCase.id, body);
      setConfirmSuperAdmin(false);

      if (!result.ok) {
        hideSavingOverlay();
        if (result.stale) {
          pushToast(STALE_RELOADED, "error");
          router.refresh();
        } else {
          pushToast(result.message, "error");
        }
        return;
      }

      pushToast(
        result.approvalComplete
          ? "Property and auction approved."
          : "Your sign-off is saved. Other approvals are still pending.",
        "success",
      );
      void refreshBadges();
      await onComplete();
    } catch {
      hideSavingOverlay();
      pushToast(
        "Couldn't record the approval. Reload the page, then try again.",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handlePrimarySubmit() {
    if (!canApprove || !hasSubjectIds) {
      pushToast(
        "This property and auction can't be approved yet.",
        "error",
      );
      return;
    }
    if (superAdmin) {
      setConfirmSuperAdmin(true);
    } else {
      void handleApprove();
    }
  }

  return (
    <>
      <RecordActionFooter
        rowFrom="xl"
        status={
          <span className="flex min-w-0 items-start gap-1.5 font-normal text-ink-500">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0">
              Approving records your sign-off for property and auction.
            </span>
          </span>
        }
        tone="muted"
      >
        <div className={actionsLayoutClass}>
          <div className={secondaryRowClass}>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onBack}
              className={`${secondaryButtonClass} gap-1`}
            >
              <ArrowLeft className="size-3.5 shrink-0" />
              <span>
                Back<span className="hidden md:inline"> to property</span>
              </span>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={
                busy ||
                auctionReturned ||
                !workspace.workspace.actions.requestAuctionChanges.eligible
              }
              onClick={onRequestChanges}
              className={secondaryButtonClass}
            >
              Request <span className="hidden md:inline">auction </span>changes
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={
                busy ||
                auctionReturned ||
                !workspace.workspace.actions.rejectAuction.eligible
              }
              onClick={onReject}
              className={dangerButtonClass}
            >
              Reject auction
            </Button>
          </div>
          <Button
            type="button"
            disabled={busy || !canApprove || !hasSubjectIds}
            onClick={handlePrimarySubmit}
            className={primaryButtonClass}
          >
            {submitting ? "Approving…" : "Approve property & auction"}
          </Button>
        </div>
      </RecordActionFooter>
      {confirmSuperAdmin ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-ink-900/50 px-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl sm:p-6">
            <div className="flex gap-4">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-600">
                <AlertTriangle className="size-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-lg font-semibold text-ink-800">
                  Approve as Superadmin?
                </h3>
                <p className="mt-2 text-sm text-ink-600">
                  This will approve all remaining steps for both property and
                  auction. Continue?
                </p>
              </div>
            </div>
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmSuperAdmin(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={busy || !canApprove || !hasSubjectIds}
                onClick={() => void handleApprove()}
                className="bg-brand text-white hover:bg-brand-active disabled:opacity-50"
              >
                Approve all
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
