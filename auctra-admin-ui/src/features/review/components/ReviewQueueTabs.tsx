import Link from "next/link";
import type { ReviewCaseStatus } from "@/lib/api/types/review";
import type { ReviewQueueView } from "@/features/review/lib/queue-params";
import { toQueueSearch, type ReviewQueueParams } from "@/features/review/lib/queue-params";
import { cn } from "cn";

export type ReviewQueueCounts = {
  open?: string;
  correction?: string;
  drafts?: string;
  rejected?: string;
  approved?: string;
  /** STALE_CANDIDATE source listings (missing from latest inventory). */
  missingFromSource?: string;
};

const TABS: Array<{
  key: keyof ReviewQueueCounts;
  label: string;
  status?: ReviewCaseStatus;
  view?: ReviewQueueView;
  reviewersOnly?: boolean;
}> = [
  { key: "open", label: "To review", status: "OPEN", reviewersOnly: true },
  {
    key: "correction",
    label: "Needs correction",
    view: "needs-correction",
    reviewersOnly: true,
  },
  { key: "drafts", label: "My drafts", view: "my-drafts", reviewersOnly: true },
  {
    key: "missingFromSource",
    label: "Missing from source",
    view: "missing-from-source",
    reviewersOnly: true,
  },
  { key: "rejected", label: "Rejected", status: "REJECTED", reviewersOnly: true },
  {
    key: "approved",
    label: "Submitted for approval",
    status: "APPROVED",
    reviewersOnly: true,
  },
];

type ReviewQueueTabsProps = {
  params: ReviewQueueParams;
  counts?: ReviewQueueCounts;
  showReview?: boolean;
};

function tabLabel(label: string, count: string | undefined, active: boolean) {
  if (count == null) return label;
  return (
    <span className="flex items-center gap-1.5">
      {label}
      <span 
        className={cn(
          "rounded-full px-2 py-0.5 text-xs font-bold leading-4",
          active ? "bg-white/20 text-white" : "bg-ink-100 text-ink-700"
        )}
      >
        {count}
      </span>
    </span>
  );
}

/** Steward tabs only. Approval lives on Properties / Auctions. */
export function ReviewQueueTabs({
  params,
  counts,
  showReview = true,
}: ReviewQueueTabsProps) {
  const tabs = TABS.filter((tab) => !tab.reviewersOnly || showReview);
  return (
    <nav className="mb-5 flex overflow-x-auto whitespace-nowrap gap-3 p-1 [&::-webkit-scrollbar]:hidden">
      {tabs.map((tab) => {
        const active = tab.view
          ? params.view === tab.view
          : !params.view && !params.inbox && params.status === tab.status;
        return (
          <Link
            key={tab.key}
            href={toQueueSearch({
              sourceId: params.sourceId,
              caseType: params.caseType,
              q: params.q,
              bankName: params.bankName,
              city: params.city,
              checks: params.checks,
              sort: params.sort,
              status: tab.status,
              view: tab.view ?? "",
              inbox: "",
            })}
            className={cn(
              "flex h-9 items-center justify-center rounded-full px-4 text-sm font-semibold transition-colors shrink-0",
              active
                ? "bg-brand text-white"
                : "border border-ink-200 bg-white text-ink-700 hover:bg-gray-50",
            )}
          >
            {tabLabel(tab.label, counts?.[tab.key], active)}
          </Link>
        );
      })}
    </nav>
  );
}
