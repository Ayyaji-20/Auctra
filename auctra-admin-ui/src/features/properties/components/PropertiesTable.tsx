"use client";

import Link from "next/link";
import { WebsiteVisibilityBadge } from "@/features/catalogue/components/WebsiteVisibilityBadge";
import { UpdateTag } from "@/features/catalogue/components/UpdateTag";
import { UpdateReadyBadge } from "@/features/catalogue/components/UpdateReadyBadge";
import { WebsiteStateBadge } from "@/features/catalogue/components/WebsiteStateBadge";
import { PublishingStatusBadge } from "@/features/catalogue/components/PublishingStatusBadge";
import { useRecordNavigation } from "@/hooks/useRecordNavigation";
import { ApprovalProgress } from "@/features/approval/components/ApprovalProgress";
import type { PropertyTableRow } from "@/features/catalogue/lib/rows";
import { formatUpdatedAt } from "@/features/catalogue/lib/format";

type PropertiesTableProps = {
  items: PropertyTableRow[];
};

/** Unified accessible record table for properties across all viewports. */
export function PropertiesTable({ items }: PropertiesTableProps) {
  const { onRowClick, onNavigate } = useRecordNavigation();

  return (
    <div className="w-full overflow-x-auto rounded-xl border border-border bg-card shadow-[0_1px_2px_rgb(16_24_40_/_0.04)]">
      <table className="w-full min-w-[840px] text-left text-sm md:min-w-[1040px]">
        <thead className="border-b border-border text-xs tracking-wide text-muted-foreground uppercase">
          <tr>
            <th
              scope="col"
              className="w-[22rem] min-w-[20rem] max-w-[26rem] px-4 py-3 font-medium"
            >
              Property
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Type
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Bank
            </th>
            <th scope="col" className="w-[8.5rem] px-4 py-3 font-medium">
              Auctions
            </th>
            <th scope="col" className="px-4 py-3 text-center font-medium">
              Approval
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Published
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Website visibility
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Updated
            </th>
          </tr>
        </thead>

        <tbody className="divide-y divide-border">
          {items.map((item) => (
            <tr
              key={item.key}
              onClick={(event) => onRowClick(event, item.href)}
              className="group cursor-pointer hover:bg-ink-50 transition-colors"
            >
              <td className="w-[22rem] min-w-[20rem] max-w-[26rem] px-4 py-3 align-top">
                <Link
                  href={item.href}
                  onNavigate={onNavigate}
                  className="font-semibold text-brand hover:underline"
                >
                  {item.title}
                </Link>
                <p className="line-clamp-2 text-xs text-ink-500">
                  {item.isUpdate ? <UpdateTag /> : null}
                  {item.subtitle}
                </p>
              </td>

              <td className="px-4 py-3 align-top text-ink-700">
                {item.propertyType || "—"}
              </td>

              <td className="px-4 py-3 align-top text-ink-700">
                {item.bankName ?? "—"}
              </td>

              <td className="w-[8.5rem] whitespace-nowrap px-4 py-3 align-top">
                <p className="text-ink-700">{item.auctionsLabel}</p>
                {item.auctionsDate ? (
                  <p className="text-xs text-ink-500">{item.auctionsDate}</p>
                ) : null}
                <p className="text-xs text-ink-500">
                  {item.auctionsRelative}
                </p>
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
                <div className="flex flex-wrap items-center gap-1.5">
                  {item.publishingStatus ? (
                    <PublishingStatusBadge status={item.publishingStatus} />
                  ) : item.websiteState ? (
                    <WebsiteStateBadge state={item.websiteState} />
                  ) : (
                    <span className="text-xs text-ink-500">
                      {item.websiteText ?? "—"}
                    </span>
                  )}
                  {item.updateReady ? <UpdateReadyBadge /> : null}
                </div>
              </td>

              <td className="px-4 py-3 align-top">
                <WebsiteVisibilityBadge visibility={item.websiteVisibility} />
              </td>
              <td className="px-4 py-3 align-top text-ink-500">
                {formatUpdatedAt(item.updatedAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
