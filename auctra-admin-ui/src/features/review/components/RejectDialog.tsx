"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { decideReviewCaseAction } from "@/features/review/actions";
import { useQueueBadges } from "@/hooks/useQueueBadges";
import type { ReviewDecisionReasonCode } from "@/lib/api/types/review";
import type { ReferenceOption } from "@/lib/reference-data";
import { STALE_RELOADED, friendlyNotice } from "@/lib/ui/friendly-notice";
import { useToastStore } from "@/stores/toast-store";
import {
  hideSavingOverlay,
  navigateUnderOverlay,
  showSavingOverlay,
} from "@/stores/ui-store";

type RejectDialogProps = {
  reviewCaseId: string;
  recordCode: string;
  version: number;
  groupId?: string;
  disabled?: boolean;
  className?: string;
  exitHref?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  showTrigger?: boolean;
  onDecided?: (result: { ok: boolean; message: string }) => void;
  /** From reference-data decisionReasonCodes (reject-relevant subset). */
  reasonOptions: ReferenceOption[];
};

/** Posts REJECT to POST /reviewCases/:id/decisions. */
export function RejectDialog({
  reviewCaseId,
  recordCode,
  version,
  groupId,
  disabled,
  className,
  exitHref = "/admin/review?status=REJECTED",
  open: openProp,
  onOpenChange,
  showTrigger = true,
  onDecided,
  reasonOptions,
}: RejectDialogProps) {
  const router = useRouter();
  const { refreshBadges } = useQueueBadges();
  const pushToast = useToastStore((state) => state.push);
  const [openInternal, setOpenInternal] = useState(false);
  const open = openProp ?? openInternal;
  const setOpen = onOpenChange ?? setOpenInternal;
  const [reasonIndex, setReasonIndex] = useState(0);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleReject() {
    const selected = reasonOptions[reasonIndex] ?? reasonOptions[0];
    if (!selected) {
      setError("Select a reason.");
      return;
    }
    const reasonNote = note.trim() || selected.label;
    setPending(true);
    setError(null);
    showSavingOverlay("Rejecting…");
    let result;
    try {
      result = await decideReviewCaseAction({
        reviewCaseId,
        version,
        decision: "REJECT",
        reasonNote,
        reasonCode: selected.code as ReviewDecisionReasonCode,
        groupId,
      });
    } catch {
      result = { ok: false, message: "Couldn't save this decision. Try again." };
    } finally {
      setPending(false);
    }
    if (!result.ok) {
      hideSavingOverlay();
      // A version conflict: reload so the next try sends the current version.
      if (result.stale) router.refresh();
      setError(result.stale ? STALE_RELOADED : friendlyNotice(result.message));
      return;
    }
    setOpen(false);
    pushToast("Listing rejected.", "success");
    void refreshBadges();
    navigateUnderOverlay(router.push, exitHref);
    onDecided?.(result);
  }

  return (
    <>
      {showTrigger ? (
        <button
          type="button"
          disabled={disabled}
          className={
            className ??
            "inline-flex h-9 items-center rounded-lg border border-ink-300 bg-white px-4 text-sm font-medium text-ink-700 hover:bg-ink-50 disabled:opacity-50"
          }
          onClick={() => setOpen(true)}
        >
          Reject
        </button>
      ) : null}
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/40 p-4">
          <div
            role="dialog"
            aria-labelledby="reject-title"
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
          >
            <h2
              id="reject-title"
              className="text-lg font-semibold text-ink-800"
            >
              Reject {recordCode}?
            </h2>
            <p className="mt-2 text-sm text-ink-500">
              Rejected records never go live.
            </p>
            <fieldset className="mt-5 grid gap-3">
              <legend className="text-sm font-medium text-ink-700">
                Reason
              </legend>
              {reasonOptions.map((option, index) => (
                <label
                  key={option.code}
                  className="flex cursor-pointer items-center gap-3 text-sm text-ink-700"
                >
                  <input
                    type="radio"
                    name="reject-reason"
                    checked={reasonIndex === index}
                    onChange={() => setReasonIndex(index)}
                    className="size-4 border-ink-300 accent-reject"
                  />
                  {option.label}
                </label>
              ))}
            </fieldset>
            <div className="mt-4">
              <label
                htmlFor="reject-note"
                className="text-sm font-medium text-ink-700"
              >
                Note (optional)
              </label>
              <textarea
                id="reject-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                className="mt-1.5 min-h-16 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm text-ink-800 outline-none focus:border-brand"
                placeholder="What should the next reviewer know?"
              />
            </div>
            {error ? (
              <p className="mt-3 text-sm text-error-700">{error}</p>
            ) : null}
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => setOpen(false)}
                className="inline-flex h-9 items-center rounded-lg border border-ink-300 bg-white px-4 text-sm font-medium text-ink-700 hover:bg-ink-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={pending || reasonOptions.length === 0}
                onClick={handleReject}
                className="inline-flex h-9 items-center rounded-lg bg-reject px-4 text-sm font-semibold text-white hover:bg-reject-hover disabled:opacity-50"
              >
                {pending ? "Rejecting…" : "Reject record"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
