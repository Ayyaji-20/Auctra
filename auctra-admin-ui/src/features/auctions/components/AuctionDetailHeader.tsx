"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Pencil } from "lucide-react";
import { CatalogueBackNav } from "@/features/catalogue/components/CatalogueBackNav";
import {
  propertyDetailHeaderActions,
  recordHeaderTitle,
} from "@/features/catalogue/lib/property-detail-header";
import { RecordScreenHeader } from "@/components/layout/RecordScreenHeader";
import { auctionHeaderSubline } from "@/features/record-detail/lib/auction-detail-model";
import type { AuctionDetailModel } from "@/features/record-detail/lib/auction-detail-model";
import { formatRelativeAuction } from "@/features/catalogue/lib/format";

import { RecordNavigation } from "@/components/shared/RecordNavigation";
import type { RecordNavigation as Navigation } from "@/lib/navigation/record-navigation";

type AuctionDetailHeaderProps = {
  actions?: ReactNode;
  model: AuctionDetailModel;
  backHref: string;
  queueNav?: Navigation | null;
  editMode?: boolean;
  onEdit?: () => void;
  onCancelEdit?: () => void;
  editDisabled?: boolean;
};

/** Auction page header — Edit, Cancel edit and Save when edit controls are provided. */
export function AuctionDetailHeader({
  actions,
  model,
  backHref,
  queueNav,
  editMode = false,
  onEdit,
  onCancelEdit,
  editDisabled = false,
}: AuctionDetailHeaderProps) {
  const relative = model.startsAt
    ? formatRelativeAuction(model.startsAt)
    : null;

  const auctionBadge =
    relative && relative !== "—" && relative !== "No upcoming"
      ? `Auction ${relative}`
      : null;

  const subline = auctionHeaderSubline(model);

  const propertyLabel = [
    model.propertyReference,
    [model.propertyTitle, model.propertyCity].filter(Boolean).join(", "),
  ]
    .filter(Boolean)
    .join(" · ");

  const showEditControls = onEdit !== undefined && onCancelEdit !== undefined;

  return (
    <RecordScreenHeader
      leading={
        <>
          <CatalogueBackNav
            href={backHref}
            label="Auctions"
            current={model.reference}
          />
        </>
      }
      trailing={queueNav ? <RecordNavigation navigation={queueNav} /> : null}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className={recordHeaderTitle}>Auction {model.reference}</h1>

          <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
            {model.statusLabel.startsWith("Approved") ? (
              <span className="rounded-full bg-success-50 px-2.5 py-0.5 text-xs font-medium text-success-700">
                {model.statusLabel}
              </span>
            ) : model.statusLabel === "Rejected" ? (
              <span className="rounded-full bg-error-50 px-2.5 py-0.5 text-xs font-medium text-error-700">
                {model.statusLabel}
              </span>
            ) : model.statusLabel === "Active" ? (
              <span className="rounded-full bg-success-50 px-2.5 py-0.5 text-xs font-medium text-success-700">
                {model.statusLabel}
              </span>
            ) : model.statusLabel === "Closed" ||
              model.statusLabel === "Cancelled" ? (
              <span className="rounded-full bg-ink-100 px-2.5 py-0.5 text-xs font-medium text-ink-700">
                {model.statusLabel}
              </span>
            ) : (
              <span className="rounded-full bg-warning-50 px-2.5 py-0.5 text-xs font-medium text-warning-700">
                {model.statusLabel}
              </span>
            )}

            {auctionBadge ? (
              <span className="rounded-full bg-error-50 px-2.5 py-0.5 text-xs font-medium text-error-700">
                {auctionBadge}
              </span>
            ) : null}

            {model.propertyHref && propertyLabel ? (
              <span className="min-w-0 break-words text-sm text-ink-500">
                For{" "}
                <Link
                  href={model.propertyHref}
                  className="font-medium text-brand underline-offset-2 hover:underline"
                >
                  {propertyLabel}
                </Link>
                {model.bankName ? ` — ${model.bankName}` : ""}
              </span>
            ) : subline ? (
              <span className="min-w-0 break-words text-sm text-ink-500">
                {subline}
              </span>
            ) : null}
          </div>
        </div>

        {actions || (showEditControls && !editMode) ? (
          <div className={propertyDetailHeaderActions}>
            {showEditControls && !editMode ? (
              <button
                type="button"
                disabled={editDisabled}
                onClick={() => onEdit?.()}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-ink-300 bg-white px-3 sm:px-4 text-sm font-medium text-ink-700 shadow-sm hover:bg-ink-50 hover:text-ink-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Pencil className="size-4" />
                Edit
              </button>
            ) : null}
            {actions}
          </div>
        ) : null}
      </div>
    </RecordScreenHeader>
  );
}
