"use client";

import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import type { ReviewWorkspaceFrom } from "@/features/review/lib/approval-workspace";
import { workspaceExitHref } from "@/features/review/lib/approval-workspace";
import {
  formatAuctionCell,
  formatReserve,
  reviewStatusLabel,
} from "@/features/review/lib/format";
import type { ReviewCaseDetail } from "@/lib/api/types/review";

import type { RecordNavigation as Navigation } from "@/lib/navigation/record-navigation";
import { recordHeaderTitle } from "@/features/catalogue/lib/property-detail-header";
import { RecordScreenHeader } from "@/components/layout/RecordScreenHeader";
import { CatalogueBackNav } from "@/features/catalogue/components/CatalogueBackNav";
import { RecordNavigation } from "@/components/shared/RecordNavigation";

type ReviewRecordHeaderProps = {
  detail: ReviewCaseDetail;
  queueNav?: Navigation | null;
  workspaceFrom?: ReviewWorkspaceFrom;
  workspaceTab?: string;
  backHref?: string;
};

function formatSourceDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}


export function ReviewRecordHeader({
  detail,
  queueNav,
  workspaceFrom = "review",
  workspaceTab,
  backHref: requestedBackHref,
}: ReviewRecordHeaderProps) {
  const { recordCode, lastSavedAt, approvalWorkspace, pendingStepName } =
    useReviewDraft();
  const backHref =
    requestedBackHref ?? workspaceExitHref(workspaceFrom, workspaceTab);
  const backLabel =
    workspaceFrom === "auctions"
      ? "Auctions"
      : workspaceFrom === "properties"
        ? "Properties"
        : "Review queue";
  const property = detail.mergedDraft?.property;
  const auction = detail.mergedDraft?.auction;
  const title = property?.title ?? detail.reviewCase.reviewSubjectKey;
  const reserve = auction?.reservePrice;
  const auctionCell = formatAuctionCell(auction?.auctionStartsAt ?? null);
  const scrapedAt = detail.source?.observedAt;
  const sourceCode = detail.source?.sourceCode;

  const metaParts = [
    auction?.bankName,
    reserve?.amount
      ? `Reserve ${formatReserve(reserve.amount, reserve.currency ?? "INR")}`
      : null,
    sourceCode ? `From ${sourceCode.toUpperCase()}` : null,
    scrapedAt ? formatSourceDate(scrapedAt) : null,
  ].filter(Boolean);

  return (
    <RecordScreenHeader
      leading={
        <CatalogueBackNav
          href={backHref}
          label={backLabel}
          current={recordCode}
        />
      }
      trailing={
        <div className="flex items-center gap-3 text-sm text-ink-500">
          {lastSavedAt ? (
            <span className="hidden whitespace-nowrap sm:inline">
              All changes saved
            </span>
          ) : null}
          {lastSavedAt && queueNav && queueNav.current !== null ? (
            <span
              className="hidden h-4 w-px bg-ink-200 sm:block"
              aria-hidden
            />
          ) : null}
          {queueNav && queueNav.current !== null ? (
            <RecordNavigation navigation={queueNav} />
          ) : null}
        </div>
      }
    >
        <h1 className={recordHeaderTitle}>
          {title}
        </h1>
        <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
          {detail.reviewCase.awaitingPublish ? (
            <span className="rounded-full bg-success-50 px-2.5 py-0.5 text-xs font-medium text-success-700">
              Approved · awaiting publish
            </span>
          ) : approvalWorkspace ? (
            <span className="rounded-full bg-warning-50 px-2.5 py-0.5 text-xs font-medium text-warning-700">
              {pendingStepName
                ? `Awaiting your approval · ${pendingStepName}`
                : "Awaiting approval"}
            </span>
          ) : (
            <span className="rounded-full bg-success-50 px-2.5 py-0.5 text-xs font-medium text-success-700">
              {reviewStatusLabel(detail.reviewCase.status)}
            </span>
          )}
          {detail.reviewCase.caseType === "UPDATE" ? (
            <span className="rounded-full bg-info-50 px-2.5 py-0.5 text-xs font-medium text-info-700">
              Update
            </span>
          ) : null}
          {auctionCell.relative ? (
            <span className="rounded-full bg-danger-surface px-2.5 py-0.5 text-xs font-medium text-error-700">
              Auction {auctionCell.relative}
            </span>
          ) : null}
          {metaParts.length > 0 ? (
            <span className="min-w-0 break-words text-sm text-ink-500">
              {metaParts.join(" · ")}
            </span>
          ) : null}
        </div>
    </RecordScreenHeader>
  );
}
