"use client";

import Link from "next/link";
import { Pencil } from "lucide-react";
import { CatalogueBackNav } from "@/features/catalogue/components/CatalogueBackNav";
import { PropertyCaseActionsMenu } from "@/features/properties/components/PropertyCaseActionsMenu";
import {
  propertyDetailHeaderActions,
  recordHeaderTitle,
} from "@/features/catalogue/lib/property-detail-header";
import { RecordScreenHeader } from "@/components/layout/RecordScreenHeader";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import { propertyCaseAuctionHref } from "@/features/record-detail/lib/auction-detail-model";
import { formatReserve } from "@/features/catalogue/lib/format";
import { recordCodeFromSubjectKey } from "@/features/review/lib/format";

import { RecordNavigation } from "@/components/shared/RecordNavigation";
import type { RecordNavigation as Navigation } from "@/lib/navigation/record-navigation";

type PropertyCaseHeaderProps = {
  detail: ReviewCaseDetail;
  backHref: string;
  onRejectOpen: () => void;
  onRequestOpen: () => void;
  queueNav?: Navigation | null;
};

export function propertyCaseTitle(detail: ReviewCaseDetail) {
  return (
    detail.mergedDraft?.property?.title ??
    detail.existingCatalogue?.property?.title ??
    (detail.reviewCase.reviewReference ??
      recordCodeFromSubjectKey(detail.reviewCase.reviewSubjectKey))
  );
}

function formatSourceDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Property-style header matching Review queue layout. */
export function PropertyCaseHeader({
  detail,
  backHref,
  onRejectOpen,
  onRequestOpen,
  queueNav,
}: PropertyCaseHeaderProps) {
  const {
    editMode,
    waitingOnGroup,
    pendingStepName,
    canDecide,
    canSubmit,
    canSave,
    pending,
    enterEditMode,
  } = useReviewDraft();
  const property = detail.mergedDraft?.property;
  const auction = detail.mergedDraft?.auction;
  const address = property?.address;
  const reserve = auction?.reservePrice;
  const recordCode =
    detail.reviewCase.reviewReference ??
    recordCodeFromSubjectKey(detail.reviewCase.reviewSubjectKey);
  const title = propertyCaseTitle(detail);
  const showActions = canDecide || canSubmit || canSave;
  const auctionHref = propertyCaseAuctionHref(detail);
  const scrapedAt = detail.source?.observedAt;
  const sourceCode = detail.source?.sourceCode;
  const cityState = address?.city
    ? `${address.city}${address.state ? `, ${address.state}` : ""}`
    : null;

  const metaParts = [
    auction?.bankName,
    reserve?.amount
      ? `Reserve ${formatReserve(reserve.amount, reserve.currency ?? "INR")}`
      : null,
    cityState,
    sourceCode ? `From ${sourceCode.toUpperCase()}` : null,
    scrapedAt ? formatSourceDate(scrapedAt) : null,
  ].filter(Boolean);

  return (
    <RecordScreenHeader
      leading={
        <>
          <CatalogueBackNav
            href={backHref}
            label="Properties"
            current={recordCode}
          />
        </>
      }
      trailing={queueNav ? <RecordNavigation navigation={queueNav} /> : null}
    >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className={recordHeaderTitle}>
              {title}
            </h1>
            <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
              {detail.reviewCase.status === "APPROVED" ? (
                <span className="rounded-full bg-success-50 px-2.5 py-0.5 text-xs font-medium text-success-700">
                  Approved
                </span>
              ) : detail.reviewCase.awaitingPublish ? (
                <span className="rounded-full bg-success-50 px-2.5 py-0.5 text-xs font-medium text-success-700">
                  Approved · awaiting publish
                </span>
              ) : detail.reviewCase.status === "REJECTED" ? (
                <span className="rounded-full bg-error-50 px-2.5 py-0.5 text-xs font-medium text-error-700">
                  Rejected
                </span>
              ) : pendingStepName && canDecide && !waitingOnGroup ? (
                <span className="rounded-full bg-info-50 px-2.5 py-0.5 text-xs font-medium text-info-700">
                  Awaiting your approval · {pendingStepName}
                </span>
              ) : (
                <span className="rounded-full bg-warning-50 px-2.5 py-0.5 text-xs font-medium text-warning-700">
                  {detail.approval?.approvalInProgress ? "Awaiting approval" : "Pending review"}
                </span>
              )}
              {metaParts.length > 0 ? (
                <span className="min-w-0 break-words text-sm text-ink-500">
                  {metaParts.join(" · ")}
                  {" · "}
                  <Link
                    href={auctionHref}
                    className="font-medium text-brand underline-offset-2 hover:underline"
                  >
                    Auction {recordCode}
                  </Link>
                </span>
              ) : null}
            </div>
          </div>

          {showActions ? (
            <div className={propertyDetailHeaderActions}>
              {editMode ? null : (
                <button
                  type="button"
                  disabled={
                    pending !== null || Boolean(waitingOnGroup && !canDecide)
                  }
                  onClick={enterEditMode}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-ink-300 bg-white px-3 sm:px-4 text-sm font-medium text-ink-700 shadow-sm hover:bg-ink-50 hover:text-ink-800 disabled:opacity-50"
                >
                  <Pencil className="size-4" />
                  Edit
                </button>
              )}
              <PropertyCaseActionsMenu
                onRejectOpen={onRejectOpen}
                onRequestOpen={onRequestOpen}
              />
            </div>
          ) : null}
        </div>
    </RecordScreenHeader>
  );
}
