"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  checkBadgeClassName,
  checkBadges,
  formatAuctionCell,
  propertyTitleLabel,
  recordCodeLabel,
} from "@/features/review/lib/format";
import type { ReviewQueueItem } from "@/lib/api/types/review";

export type ReviewFirstTableDetailRoute = "review" | "property-case";

type ReviewFirstTableProps = {
  items: ReviewQueueItem[];
  emptyMessage?: string;
  /** Row links for stewards vs approvers who only open the property case view. */
  detailRoute?: ReviewFirstTableDetailRoute;
};

function hrefForItem(
  item: ReviewQueueItem,
  detailRoute: ReviewFirstTableDetailRoute,
): string {
  if (detailRoute === "property-case") {
    return `/admin/properties/case/${item.reviewCaseId}`;
  }
  return `/admin/review/${item.reviewCaseId}`;
}

/** Compact “Review first” table on desktop, stacked cards on mobile. */
export function ReviewFirstTable({
  items,
  emptyMessage = "No open review cases.",
  detailRoute = "review",
}: ReviewFirstTableProps) {
  const router = useRouter();
  const getHref = (item: ReviewQueueItem) => hrefForItem(item, detailRoute);
  if (items.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border bg-card px-4 py-8 text-sm text-muted-foreground">
        {emptyMessage}
      </p>
    );
  }

  return (
    <>
      <ul className="grid gap-3 md:hidden">
        {items.map((item) => {
          const auction = formatAuctionCell(item.auctionStartsAt);
          const href = getHref(item);
          return (
            <li
              key={item.reviewCaseId}
              onClick={(e) => {
                const target = e.target as HTMLElement | null;
                if (target?.closest("a, button, input, textarea, select, [data-prevent-row-click]")) {
                  return;
                }
                const selection = window.getSelection();
                if (selection && selection.toString().trim().length > 0) {
                  return;
                }
                if (e.metaKey || e.ctrlKey) {
                  window.open(href, "_blank");
                } else {
                  router.push(href);
                }
              }}
              className="cursor-pointer rounded-xl border border-border bg-card px-4 py-3 hover:border-primary/50 transition-colors"
            >
              <p className="text-sm font-semibold text-foreground">
                {propertyTitleLabel(item)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {item.bankName ?? "—"}
                {item.city ? ` · ${item.city}` : ""}
              </p>
              <div className="mt-3 flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  {auction.date}
                  {auction.relative ? ` · ${auction.relative}` : ""}
                </p>
                <Button asChild size="sm">
                  <Link href={href}>Review</Link>
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="hidden overflow-x-auto rounded-xl border border-border bg-card md:block">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="border-b border-border text-xs tracking-wide text-muted-foreground uppercase">
            <tr>
              <th className="px-4 py-3 font-medium">Record</th>
              <th className="px-4 py-3 font-medium">Property</th>
              <th className="px-4 py-3 font-medium">Bank</th>
              <th className="px-4 py-3 font-medium">Auction</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">
                <span className="sr-only">Review</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {items.map((item) => {
              const auction = formatAuctionCell(item.auctionStartsAt);
              const href = getHref(item);
              return (
                <tr
                  key={item.reviewCaseId}
                  onClick={(e) => {
                    const target = e.target as HTMLElement | null;
                    if (target?.closest("a, button, input, textarea, select, [data-prevent-row-click]")) {
                      return;
                    }
                    const selection = window.getSelection();
                    if (selection && selection.toString().trim().length > 0) {
                      return;
                    }
                    if (e.metaKey || e.ctrlKey) {
                      window.open(href, "_blank");
                    } else {
                      router.push(href);
                    }
                  }}
                  className="group cursor-pointer hover:bg-muted/50 transition-colors"
                >
                  <td className="px-4 py-3 align-top">
                    <p className="font-medium text-foreground">
                      {recordCodeLabel(item)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {item.primarySourceCode ?? "Unknown source"}
                    </p>
                  </td>
                  <td className="px-4 py-3 align-top">
                    <p className="font-medium text-foreground">
                      {propertyTitleLabel(item)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {item.city ?? "—"}
                    </p>
                  </td>
                  <td className="px-4 py-3 align-top text-foreground">
                    {item.bankName ?? "—"}
                  </td>
                  <td className="px-4 py-3 align-top">
                    <p className="text-foreground">{auction.date}</p>
                    <p className="text-xs text-muted-foreground">
                      {auction.relative}
                    </p>
                  </td>
                  <td className="px-4 py-3 align-top whitespace-nowrap">
                    <div className="flex flex-col items-start gap-1">
                      {checkBadges(item).map((badge) => (
                        <span
                          key={badge.key}
                          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${checkBadgeClassName(badge.tone)}`}
                        >
                          {badge.label}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-4 py-3 align-top text-right">
                    <Button asChild size="sm">
                      <Link href={getHref(item)}>
                        Review
                      </Link>
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
