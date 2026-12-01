"use client";

import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { draftFieldLabel } from "@/features/review/lib/changes";
import type { ReviewDraftValues } from "@/features/review/lib/draft";

/** Shown when someone else saved this listing while the operator was editing it. */
export function StaleDraftNotice({
  overlap,
  onUseTheirs,
  onKeepMine,
}: {
  overlap: Array<keyof ReviewDraftValues>;
  onUseTheirs: () => void;
  onKeepMine: () => void;
}) {
  return (
    <div
      role="alert"
      className="fixed inset-x-4 top-20 z-40 mx-auto max-w-xl rounded-lg border border-warning-200 bg-warning-50 p-4 text-sm text-warning-700 shadow-lg"
    >
      <p className="flex items-center gap-2 font-medium">
        <AlertTriangle className="size-4" />
        Someone else saved this listing while you were editing.
      </p>
      <p className="mt-1">
        {overlap.length
          ? `You both changed: ${overlap.map(draftFieldLabel).join(", ")}. Keeping your edits replaces their values for these fields.`
          : "Your edits don't touch the fields they changed."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={onUseTheirs}>
          Discard my edits
        </Button>
        <Button type="button" onClick={onKeepMine}>
          Keep my edits on their version
        </Button>
      </div>
    </div>
  );
}
