"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { decideReviewCaseAction } from "@/features/review/actions";
import { useQueueBadges } from "@/hooks/useQueueBadges";
import { STALE_RELOADED, friendlyNotice } from "@/lib/ui/friendly-notice";
import { useToastStore } from "@/stores/toast-store";
import {
  hideSavingOverlay,
  navigateUnderOverlay,
  showSavingOverlay,
} from "@/stores/ui-store";

type RequestChangesDialogProps = {
  reviewCaseId: string;
  recordCode: string;
  version: number;
  groupId?: string;
  disabled?: boolean;
  exitHref?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  showTrigger?: boolean;
};

/** Posts REQUEST_CHANGES to POST /reviewCases/:id/decisions. */
export function RequestChangesDialog({
  reviewCaseId,
  recordCode,
  version,
  groupId,
  disabled,
  exitHref = "/admin/review",
  open: openProp,
  onOpenChange,
  showTrigger = true,
}: RequestChangesDialogProps) {
  const router = useRouter();
  const { refreshBadges } = useQueueBadges();
  const pushToast = useToastStore((state) => state.push);
  const [openInternal, setOpenInternal] = useState(false);
  const open = openProp ?? openInternal;
  const setOpen = onOpenChange ?? setOpenInternal;
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit() {
    const reasonNote = note.trim();
    if (!reasonNote) {
      setError("Add a note so the steward knows what to fix.");
      return;
    }
    setPending(true);
    setError(null);
    showSavingOverlay("Sending…");
    let result;
    try {
      result = await decideReviewCaseAction({
        reviewCaseId,
        version,
        decision: "REQUEST_CHANGES",
        reasonNote,
        reasonCode: "OPERATOR_DECISION",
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
    pushToast("Sent back for changes.", "success");
    void refreshBadges();
    navigateUnderOverlay(router.push, exitHref);
  }

  return (
    <>
      {showTrigger ? (
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => setOpen(true)}
        >
          Request changes
        </Button>
      ) : null}
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-4">
          <div
            role="dialog"
            aria-labelledby="request-changes-title"
            className="w-full max-w-md rounded-2xl bg-background p-6 shadow-xl"
          >
            <h2 id="request-changes-title" className="text-lg font-semibold">
              Send {recordCode} back?
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              The steward will see this case again under To review.
            </p>
            <div className="mt-4">
              <Label htmlFor="request-changes-note">What needs to change</Label>
              <textarea
                id="request-changes-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                className="mt-1 min-h-16 w-full rounded-lg border border-input px-3 py-2 text-sm"
                placeholder="Describe the correction."
              />
            </div>
            {error ? (
              <p className="mt-3 text-sm text-danger">{error}</p>
            ) : null}
            <div className="mt-6 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={pending}
                onClick={() => void handleSubmit()}
              >
                {pending ? "Sending…" : "Request changes"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
