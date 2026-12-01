import type { WebsiteState } from "@/lib/api/types/catalogue";
import { websiteStateLabel } from "@/features/catalogue/lib/format";

/** Published / not published / removed indicator. */
export function WebsiteStateBadge({ state }: { state: WebsiteState }) {
  const pillClass =
    state === "PUBLISHED"
      ? "bg-success-50 text-success-700"
      : state === "REMOVED"
        ? "bg-error-50 text-error-700"
        : "bg-warning-50 text-warning-700";
  return (
    <span
      className={`inline-flex shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${pillClass}`}
    >
      {websiteStateLabel(state)}
    </span>
  );
}
