"use client";

import { Check, Loader2 } from "lucide-react";

type SaveOverlayProps = {
  state: "idle" | "saving" | "saved";
  pendingLabel?: string;
  doneLabel?: string;
};

/** Center-screen feedback while a review or catalogue action runs. */
export function SaveOverlay({
  state,
  pendingLabel = "Saving…",
  doneLabel = "Saved",
}: SaveOverlayProps) {
  if (state === "idle") {
    return null;
  }

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-white/70 backdrop-blur-[1px]">
      {state === "saving" ? (
        <div
          className="fixed inset-x-0 top-0 h-1 overflow-hidden bg-ink-300"
          role="progressbar"
          aria-label={pendingLabel}
        >
          <div className="h-full w-full animate-pulse bg-brand motion-reduce:animate-none" />
        </div>
      ) : null}
      <div className="flex min-w-[16rem] flex-col items-center gap-3 rounded-xl bg-white px-8 py-6 shadow-lg ring-1 ring-ink-200">
        {state === "saving" ? (
          <>
            <Loader2 className="size-8 animate-spin text-brand" />
            <p className="text-center text-sm font-medium text-ink-700">
              {pendingLabel}
            </p>
          </>
        ) : (
          <>
            <span className="flex size-10 items-center justify-center rounded-full bg-brand-tint text-brand">
              <Check className="size-5" />
            </span>
            <p className="text-sm font-semibold text-brand">{doneLabel}</p>
          </>
        )}
      </div>
    </div>
  );
}
