"use client";

import { Check } from "lucide-react";
import { RecordActionFooter } from "@/components/layout/RecordActionFooter";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import { Button } from "@/components/ui/button";
import type { ApprovalWizardStep } from "@/features/review/lib/paired-draft";

type Props = {
  step: ApprovalWizardStep;
  onCancel: (cancel: () => void) => void;
};

export function PairedApprovalEditFooter({ step, onCancel }: Props) {
  const { editMode, pending, mediaBusy, canSave, save, cancelEdit } =
    useReviewDraft();
  if (!editMode) return null;
  return (
    <RecordActionFooter
      status={step === "property" ? "Editing property" : "Editing auction"}
      description="Saving changes does not approve this review."
    >
      <Button
        type="button"
        variant="outline"
        disabled={pending !== null || mediaBusy != null}
        onClick={() => onCancel(cancelEdit)}
      >
        Cancel edit
      </Button>
      <Button
        type="button"
        disabled={pending !== null || !canSave}
        onClick={() => void save()}
        className="gap-1.5 bg-brand text-white hover:bg-brand-active"
      >
        <Check className="size-4" />
        {pending === "save" ? "Saving…" : "Save"}
      </Button>
    </RecordActionFooter>
  );
}
