"use client";

import Link from "next/link";
import { WebsiteVisibilityBadge } from "@/features/catalogue/components/WebsiteVisibilityBadge";
import { UpdateTag } from "@/features/catalogue/components/UpdateTag";
import { useRecordNavigation } from "@/hooks/useRecordNavigation";
import { ApprovalProgress } from "@/features/approval/components/ApprovalProgress";
import type { AuctionTableRow } from "@/features/catalogue/lib/rows";
import {
  formatCatalogueDate,
  formatRelativeAuction,
  formatReserve,
} from "@/features/catalogue/lib/format";

type AuctionsTableProps = {
  items: AuctionTableRow[];
};

/** Unified accessible record table for auctions across all viewports. */
export function AuctionsTable({ items }: AuctionsTableProps) {
  const { onRowClick, onNavigate } = useRecordNavigation();

  return (
    <div className="w-full overflow-x-auto rounded-xl border border-border bg-card shadow-[0_1px_2px_rgb(16_24_40_/_0.04)]">
      <table className="w-full min-w-[840px] text-left text-sm md:min-w-[1040px]">
        <thead className="border-b border-border text-xs tracking-wide text-muted-foreground uppercase">
          <tr>
            <th scope="col" className="px-4 py-3 font-medium">
              Auction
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
              Auction date
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Reserve
            </th>
            <th scope="col" className="px-4 py-3 text-center font-medium">
              Approvals
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Website visibility
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {items.map((item) => (
            <tr
              key={item.key}
              onClick={(event) => onRowClick(event, item.href)}
              className="group cursor-pointer hover:bg-muted/50 transition-colors"
            >
              <td className="px-4 py-3 align-top font-medium">
                <Link
                  href={item.href}
                  onNavigate={onNavigate}
                  className="text-foreground hover:underline group-hover:text-primary transition-colors"
                >
                  {item.reference}
                </Link>
                {item.isUpdate ? (
                  <p className="mt-0.5">
                    <UpdateTag />
                  </p>
                ) : null}
              </td>
              <td className="w-[22rem] min-w-[20rem] max-w-[26rem] px-4 py-3 align-top">
                <p className="line-clamp-2 font-medium">{item.propertyTitle}</p>
                <p className="line-clamp-1 text-xs text-muted-foreground">
                  {item.propertyHint}
                </p>
              </td>
              <td className="px-4 py-3 align-top">{item.bankName ?? "—"}</td>
              <td className="px-4 py-3 align-top">
                <p>{formatCatalogueDate(item.startsAt)}</p>
                <p className="text-xs text-muted-foreground">
                  {formatRelativeAuction(item.startsAt)}
                </p>
              </td>
              <td className="px-4 py-3 align-top">
                {formatReserve(item.reserveAmount, item.currency)}
              </td>
              <td className="px-4 py-3 align-top text-center">
                <div className="flex items-center justify-center">
                  {item.approvalTotal != null && item.approvalTotal > 0 ? (
                    <ApprovalProgress
                      progress={{
                        completed: item.approvalCompleted ?? 0,
                        total: item.approvalTotal,
                      }}
                      steps={item.approvalSteps}
                    />
                  ) : (
                    <span className="text-xs text-ink-500">—</span>
                  )}
                </div>
              </td>
              <td className="px-4 py-3 align-top">
                <WebsiteVisibilityBadge visibility={item.websiteVisibility} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
