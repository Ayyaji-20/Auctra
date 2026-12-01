import type { ReactNode } from "react";
import { cn } from "cn";
import { PinnedActionBar } from "@/components/layout/PinnedActionBar";

type RecordActionFooterProps = {
  status: ReactNode;
  tone?: "default" | "muted" | "danger";
  description?: ReactNode;
  /**
   * Viewport where the note and the actions sit on one row. Paired approval
   * stays stacked through tablet width, because the sidebar is already open
   * at md and the four actions do not fit beside it.
   */
  rowFrom?: "md" | "xl";
  /** Secondary actions first, the primary action last (it is pushed right on mobile). */
  children: ReactNode;
};

const toneClass = {
  default: "text-ink-800",
  muted: "text-ink-500",
  danger: "text-danger",
} as const;

/** Bottom action bar for review, property and auction records. */
export function RecordActionFooter({
  status,
  tone = "default",
  description,
  rowFrom = "md",
  children,
}: RecordActionFooterProps) {
  const rowClass =
    rowFrom === "xl"
      ? "xl:flex-row xl:items-center xl:justify-between xl:gap-4"
      : "md:flex-row md:items-center md:justify-between md:gap-4";
  const actionsClass =
    rowFrom === "xl"
      ? "w-full xl:w-auto xl:shrink-0 xl:gap-x-5 xl:[&>*:last-child]:ml-0"
      : "shrink-0 md:w-auto md:gap-x-5 md:[&>*:last-child]:ml-0";
  return (
    <PinnedActionBar className="border-t border-ink-200 bg-white px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-4px_12px_rgba(16,24,40,0.08)] md:z-10 md:px-6 md:pt-3 md:pb-3 md:shadow-none">
      <div className={cn("flex w-full min-w-0 flex-col gap-2", rowClass)}>
        <div className="min-w-0 text-xs">
          <p className={cn("font-medium", toneClass[tone])}>{status}</p>
          {description ? (
            <p className="mt-0.5 hidden leading-relaxed text-ink-500 md:block">
              {description}
            </p>
          ) : null}
        </div>
        <div
          className={cn(
            "flex w-full min-w-0 flex-wrap items-center justify-end gap-x-4 gap-y-2 [&>*:last-child]:ml-auto",
            actionsClass,
          )}
        >
          {children}
        </div>
      </div>
    </PinnedActionBar>
  );
}
