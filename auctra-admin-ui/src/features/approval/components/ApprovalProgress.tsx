import type { CatalogueApprovalProgress } from "@/lib/api/types/review";

export type ApprovalDot = "APPROVED" | "PENDING" | "REJECTED";

const DOT_CLASS: Record<ApprovalDot, string> = {
  APPROVED: "bg-success-500",
  PENDING: "bg-ink-300",
  REJECTED: "bg-error-500",
};

function dotsFor(
  progress: CatalogueApprovalProgress,
  steps?: ApprovalDot[],
): ApprovalDot[] {
  if (steps && steps.length > 0) return steps;
  const completed = Math.max(progress.completed, 0);
  return Array.from({ length: progress.total }, (_, index) =>
    index < completed ? "APPROVED" : "PENDING",
  );
}

/**
 * Approval dots: green approved, gray pending, red for the step that rejected.
 * Fill and count come from the API only.
 */
export function ApprovalProgress({
  progress,
  steps,
}: {
  progress: CatalogueApprovalProgress;
  /** One status per step in approval order; overrides completed/total. */
  steps?: ApprovalDot[];
}) {
  const dots = dotsFor(progress, steps);
  if (dots.length === 0) {
    return <span className="text-xs text-ink-500">—</span>;
  }
  const approved = dots.filter((dot) => dot === "APPROVED").length;
  const rejected = dots.includes("REJECTED");
  return (
    <span
      className="inline-flex items-center gap-1"
      aria-label={
        rejected
          ? `Rejected, ${approved} of ${dots.length} approvals`
          : `${approved} of ${dots.length} approvals`
      }
    >
      {dots.map((dot, index) => (
        <span
          key={index}
          className={`size-2 rounded-full ${DOT_CLASS[dot]}`}
        />
      ))}
    </span>
  );
}
