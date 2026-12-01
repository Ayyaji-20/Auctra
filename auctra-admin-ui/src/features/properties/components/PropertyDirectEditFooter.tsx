"use client";

import { RecordActionFooter } from "@/components/layout/RecordActionFooter";
import { Button } from "@/components/ui/button";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";

export function PropertyDirectEditFooter({ exitHref }: { exitHref: string }) {
  const { pending, save, missingRequired } = useReviewDraft();
  const router = useRouter();

  const missingCount = Object.keys(missingRequired).length;

  return (
    <RecordActionFooter
      status={
        missingCount > 0
          ? `Fill in ${missingCount} required field${missingCount === 1 ? "" : "s"} to save`
          : "Editing property"
      }
      tone={missingCount > 0 ? "danger" : "default"}
      description="Changes apply to the catalogue when you save."
    >
          <Button
            type="button"
            variant="outline"
            disabled={pending !== null}
            onClick={() => router.push(exitHref)}
            className="text-sm font-medium text-ink-700"
          >
            Cancel edit
          </Button>
          <Button
            type="button"
            disabled={pending !== null || missingCount > 0}
            onClick={() => void save()}
            className="gap-1.5 bg-brand text-white hover:bg-brand/90"
          >
            <Check className="size-4" />
            {pending === "save" ? "Saving…" : "Save"}
          </Button>
    </RecordActionFooter>
  );
}
