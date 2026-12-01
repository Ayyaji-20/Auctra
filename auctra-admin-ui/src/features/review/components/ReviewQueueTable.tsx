"use client";

import Link from "next/link";
import { useRecordNavigation } from "@/hooks/useRecordNavigation";
import { EmptyState } from "@/components/shared/EmptyState";
import type { ReviewQueueItem } from "@/lib/api/types/review";
import { withReturnTo } from "@/lib/navigation/return-to";
import {
  checkBadgeClassName,
  checkBadges,
  formatAuctionCell,
  formatReceived,
  latestRunAt,
  formatReserve,
  propertyTitleLabel,
  recordCodeLabel,
  reviewStatusLabel,
} from "@/features/review/lib/format";

type ReviewQueueTableProps = {
  items: ReviewQueueItem[];
  returnTo: string;
};

function caseHref(item: ReviewQueueItem, returnTo: string) {
  return withReturnTo(`/admin/review/${item.reviewCaseId}`, returnTo);
}

/** Paginated review queue table across all viewports. */
export function ReviewQueueTable({ items, returnTo }: ReviewQueueTableProps) {
  const { onRowClick, onNavigate } = useRecordNavigation();

  if (items.length === 0) {
    return (
      <EmptyState
        title="No cases in this view"
        description="Try another status, source, or search. Default is OPEN (To review)."
      />
    );
  }

  return (
    <div className="w-full overflow-x-auto rounded-xl border border-border bg-card shadow-[0_1px_2px_rgb(16_24_40_/_0.04)]">
      <table className="w-full min-w-[840px] text-left text-sm md:min-w-[1040px]">
        <thead className="border-b border-border text-xs tracking-wide text-muted-foreground uppercase">
          <tr>
            <th scope="col" className="px-4 py-3 font-medium">
              Review ref.
            </th>
            <th
              scope="col"
              className="w-[22rem] min-w-[20rem] max-w-[26rem] px-4 py-3 font-medium"
            >
              Property
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Bank
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Auction
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Reserve
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Checks
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Received
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {items.map((item) => {
            const auction = formatAuctionCell(item.auctionStartsAt);
            const href = caseHref(item, returnTo);
            return (
              <tr
                key={item.reviewCaseId}
                onClick={(event) => onRowClick(event, href)}
                className="group cursor-pointer hover:bg-muted/50 transition-colors"
              >
                <td className="px-4 py-3 align-top">
                  <Link
                    href={href}
                    onNavigate={onNavigate}
                    className="font-medium text-foreground hover:underline group-hover:text-primary transition-colors"
                  >
                    {recordCodeLabel(item)}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    {item.primarySourceCode ?? "Unknown source"}
                  </p>
                </td>
                <td className="w-[22rem] min-w-[20rem] max-w-[26rem] px-4 py-3 align-top">
                  <p className="line-clamp-2 font-medium text-foreground group-hover:text-primary transition-colors">
                    {propertyTitleLabel(item)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {item.city ?? "—"}
                  </p>
                </td>
                <td className="px-4 py-3 align-top">{item.bankName ?? "—"}</td>
                <td className="px-4 py-3 align-top">
                  <p>{auction.date}</p>
                  <p className="text-xs text-muted-foreground">
                    {auction.relative}
                  </p>
                </td>
                <td className="px-4 py-3 align-top">
                  {formatReserve(item.reservePrice, item.currency)}
                </td>
                <td className="px-4 py-3 align-top">
                  <div className="flex flex-col items-start gap-1">
                    {checkBadges(item).map((badge) => (
                      <span
                        key={badge.key}
                        className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${checkBadgeClassName(badge.tone)}`}
                      >
                        {badge.label}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-3 align-top text-muted-foreground">
                  {formatReceived(latestRunAt(item))}
                  <p className="sr-only">{reviewStatusLabel(item.status)}</p>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
