"use client";

import {
  AUCTION_DETAIL_TABS,
  type AuctionDetailTab,
  type AuctionDetailTabCounts,
} from "@/features/auctions/lib/auction-detail-tabs";
import { approvalLabel } from "@/features/catalogue/lib/format";
import { cn } from "cn";
import { ActivityCountBadge } from "@/features/catalogue/components/RecordDetailTabs";

type AuctionDetailTabBarProps = {
  active: AuctionDetailTab;
  onChange: (tab: AuctionDetailTab) => void;
  counts: AuctionDetailTabCounts;
  includeReviewTabs?: boolean;
  activityCount?: number;
};

/** Horizontal tabs — mock 17 Overview / Approvals / Leads */
export function AuctionDetailTabBar({
  active,
  onChange,
  counts,
  includeReviewTabs = false,
  activityCount = 0,
}: AuctionDetailTabBarProps) {
  const tabs = includeReviewTabs
    ? [
        AUCTION_DETAIL_TABS[0]!,
        { id: "media" as const, label: "Documents" },
        { id: "activity" as const, label: "Activity" },
        ...AUCTION_DETAIL_TABS.slice(1),
      ]
    : AUCTION_DETAIL_TABS;
  return (
    <nav className="-mx-3 overflow-x-auto border-b border-ink-200 px-3 pb-1 sm:-mx-4 sm:px-4 md:-mx-6 md:px-6">
      <div className="flex gap-5 text-sm sm:gap-6">
        {tabs.map((tab) => {
          const isActive = active === tab.id;
          const suffix =
            tab.id === "approvals" && counts.approvalTotal > 0
              ? ` ${approvalLabel({
                  completed: counts.approvalCompleted,
                  total: counts.approvalTotal,
                })}`
              : tab.id === "leads" && counts.leads > 0
                ? ` (${counts.leads})`
                : "";
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChange(tab.id)}
              className={cn(
                "shrink-0 -mb-px border-b-2 pb-3 font-medium transition-colors",
                isActive
                  ? "border-brand text-brand"
                  : "border-transparent text-ink-500 hover:text-ink-700",
              )}
            >
              {tab.label}
              {suffix}
              {tab.id === "activity" ? (
                <ActivityCountBadge count={activityCount} />
              ) : null}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
