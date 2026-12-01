"use client";

import { Check } from "lucide-react";
import { RecordActionFooter } from "@/components/layout/RecordActionFooter";
import { Button } from "@/components/ui/button";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";

/** Sticky bottom bar for Auctions case edit — Save is always visible here. */
export function AuctionCaseEditFooter() {
  const {
    pending,
    editMode,
    pendingStepName,
    save,
    cancelEdit,
  } = useReviewDraft();

  if (!editMode) {
    return null;
  }

  return (
    <RecordActionFooter
      status={pendingStepName ? `Editing · ${pendingStepName}` : "Editing auction"}
      description="Unsaved changes are pending."
    >
          <Button
            type="button"
            variant="outline"
            disabled={pending !== null}
            onClick={() => void cancelEdit()}
            className="text-sm font-medium text-ink-700"
          >
            Cancel edit
          </Button>
          <Button
            type="button"
            disabled={pending !== null}
            onClick={() => void save()}
            className="gap-1.5 bg-brand px-5 text-sm text-white hover:bg-brand/90"
          >
            <Check className="size-4" />
            {pending === "save" ? "Saving…" : "Save"}
          </Button>
    </RecordActionFooter>
  );
}
