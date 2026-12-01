"use client";

import Link from "next/link";
import { useState } from "react";
import { ImageIcon } from "lucide-react";
import {
  ReadOnlyDetailField,
} from "@/features/record-detail/components/ReadOnlyDetailField";
import { MediaLightbox } from "@/features/review/components/ImageViewer";
import type {
  AuctionDetailModel,
} from "@/features/record-detail/lib/auction-detail-model";
import {
  auctionStatusLabel,
  formatCatalogueDate,
  formatCatalogueDateTime,
  formatCatalogueTime,
  formatIndianRupees,
  formatRelativeAuction,
} from "@/features/catalogue/lib/format";

function Metric({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-ink-200 bg-white p-4">
      <p className="text-[11px] font-medium tracking-wide text-ink-500 uppercase">
        {label}
      </p>
      <p className="mt-1 text-lg font-semibold text-ink-800 [overflow-wrap:anywhere]">
        {value}
      </p>
      {hint ? (
        <p className="mt-0.5 text-xs text-ink-500 [overflow-wrap:anywhere]">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function emdPercentHint(model: AuctionDetailModel) {
  const reserve = Number.parseFloat(model.reserveAmount ?? "");
  const emd = Number.parseFloat(model.emdAmount ?? "");
  if (!Number.isFinite(reserve) || reserve <= 0 || !Number.isFinite(emd)) {
    return undefined;
  }
  return `${Math.round((emd / reserve) * 100)}% of reserve`;
}

function inspectionHint(model: AuctionDetailModel) {
  const start = formatCatalogueTime(model.inspectionAt);
  const end = formatCatalogueTime(model.inspectionEndsAt);
  if (start && end) {
    return `${start}–${end}`;
  }
  return undefined;
}

function auctionEndsHint(model: AuctionDetailModel) {
  const parts = [
    model.endsAt ? `Ends ${formatCatalogueTime(model.endsAt)}` : null,
    model.startsAt ? formatRelativeAuction(model.startsAt) : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function AuctionDetailMetrics({ model }: { model: AuctionDetailModel }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
      <Metric
        label="Auction"
        value={formatCatalogueDateTime(model.startsAt)}
        hint={auctionEndsHint(model)}
      />
      <Metric
        label="Reserve price"
        value={formatIndianRupees(model.reserveAmount, model.currency)}
        hint={
          model.indicativeMarketValue
            ? `Market value: ${formatIndianRupees(model.indicativeMarketValue, model.currency)}`
            : "Market value not set"
        }
      />
      <Metric
        label="EMD"
        value={formatIndianRupees(model.emdAmount, model.currency)}
        hint={emdPercentHint(model)}
      />
      <Metric
        label="EMD deadline"
        value={formatCatalogueDateTime(model.emdDeadlineAt)}
        hint={
          model.emdDeadlineAt
            ? formatRelativeAuction(model.emdDeadlineAt)
            : undefined
        }
      />
      <Metric
        label="Inspection"
        value={formatCatalogueDateTime(model.inspectionAt)}
        hint={inspectionHint(model)}
      />
    </div>
  );
}

export function AuctionDetailsCard({
  model,
  action,
}: {
  model: AuctionDetailModel;
  action?: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-ink-200 bg-white p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="min-w-0 text-sm font-semibold text-ink-800">
          Auction details
        </h2>
        <div className="flex shrink-0 items-center gap-3">
          {action}
          {model.platformUrl ? (
            <a
              href={model.platformUrl}
              target="_blank"
              rel="noreferrer"
              className="text-xs font-medium text-brand hover:underline"
            >
              Open source listing ↗
            </a>
          ) : null}
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-4">
        <ReadOnlyDetailField
          label="Bank / branch"
          value={
            [model.bankName, model.bankBranch].filter(Boolean).join(", ") ||
            null
          }
        />
        {model.bankAddress ? (
          <div className="col-span-2">
            <ReadOnlyDetailField
              label="Bank address"
              value={model.bankAddress}
            />
          </div>
        ) : null}
        {model.branchIfsc ? (
          <ReadOnlyDetailField label="Branch IFSC" value={model.branchIfsc} />
        ) : null}
        {model.indicativeMarketValue ? (
          <ReadOnlyDetailField
            label="Indicative market value"
            value={formatIndianRupees(
              model.indicativeMarketValue,
              model.currency,
            )}
          />
        ) : null}
        <ReadOnlyDetailField
          label="Auction status"
          value={
            model.auctionStatus
              ? model.auctionStatus.charAt(0).toUpperCase() +
                model.auctionStatus.slice(1).toLowerCase().replaceAll("_", " ")
              : null
          }
        />
        <ReadOnlyDetailField label="Currency" value={model.currency} />
        {model.startsAt ? (
          <ReadOnlyDetailField
            label="Auction starts"
            value={formatCatalogueDateTime(model.startsAt)}
          />
        ) : null}
        {model.endsAt ? (
          <ReadOnlyDetailField
            label="Auction ends"
            value={formatCatalogueDateTime(model.endsAt)}
          />
        ) : null}
        {model.emdStartsAt ? (
          <ReadOnlyDetailField
            label="EMD starts"
            value={formatCatalogueDateTime(model.emdStartsAt)}
          />
        ) : null}
        {model.emdDeadlineAt ? (
          <ReadOnlyDetailField
            label="EMD deadline"
            value={formatCatalogueDateTime(model.emdDeadlineAt)}
          />
        ) : null}
        {model.inspectionAt ? (
          <ReadOnlyDetailField
            label="Inspection starts"
            value={formatCatalogueDateTime(model.inspectionAt)}
          />
        ) : null}
        {model.inspectionEndsAt ? (
          <ReadOnlyDetailField
            label="Inspection ends"
            value={formatCatalogueDateTime(model.inspectionEndsAt)}
          />
        ) : null}
        {model.officerDesignation ? (
          <ReadOnlyDetailField
            label="Auction officer & designation"
            value={model.officerDesignation}
          />
        ) : null}
        {model.incrementPrice != null ? (
          <ReadOnlyDetailField
            label="Increment price"
            value={formatIndianRupees(model.incrementPrice, model.currency)}
          />
        ) : null}
        {model.incrementPriceDuringExtension != null ? (
          <ReadOnlyDetailField
            label="Increment price during extension"
            value={formatIndianRupees(
              model.incrementPriceDuringExtension,
              model.currency,
            )}
          />
        ) : null}
        {model.extensionTriggerWindowMinutes != null ? (
          <ReadOnlyDetailField
            label="Extension trigger window"
            value={`${model.extensionTriggerWindowMinutes} minutes`}
          />
        ) : null}
        {model.extensionDurationMinutes != null ? (
          <ReadOnlyDetailField
            label="Extension duration"
            value={`${model.extensionDurationMinutes} minutes`}
          />
        ) : null}
        {model.authorisedOfficer ? (
          <ReadOnlyDetailField
            label="Inspection contact name"
            value={model.authorisedOfficer}
          />
        ) : null}
        {model.officerPhone ? (
          <ReadOnlyDetailField
            label="Inspection contact phone"
            value={model.officerPhone}
          />
        ) : null}
        <ReadOnlyDetailField label="Source" value={model.sourceCode || null} />
        <ReadOnlyDetailField
          label="Submitted"
          value={
            model.submittedAt
              ? `Scraper · ${formatCatalogueDateTime(model.submittedAt)}`
              : null
          }
        />
      </div>
    </section>
  );
}

export function AuctionPropertyCard({ model }: { model: AuctionDetailModel }) {
  const title = (
    <p className="text-sm font-semibold text-ink-800">
      {model.propertyTitle}
    </p>
  );
  const [openImage, setOpenImage] = useState(false);
  const gallery = model.propertyCoverUrl
    ? [{ url: model.propertyCoverUrl, fileName: model.propertyTitle }]
    : [];

  return (
    <>
      <section className="rounded-xl border border-ink-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-ink-800">Property</h2>
        <div className="mt-3 flex gap-3">
          <button
            type="button"
            onClick={() => model.propertyCoverUrl && setOpenImage(true)}
            className="relative size-16 shrink-0 cursor-pointer overflow-hidden rounded-lg bg-ink-100 text-ink-400 transition hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
          >
            {model.propertyCoverUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={model.propertyCoverUrl}
                alt={model.propertyTitle}
                className="h-full w-full object-cover"
              />
            ) : (
              <span className="flex h-full w-full items-center justify-center">
                <ImageIcon className="size-6" />
              </span>
            )}
          </button>
          <div className="min-w-0">
            {model.propertyHref ? (
              <Link href={model.propertyHref} className="hover:underline">
                {title}
              </Link>
            ) : (
              title
            )}
            <p className="mt-0.5 text-xs text-ink-500">
              {[model.propertyReference, model.propertyAddress]
                .filter(Boolean)
                .join(" · ") || "—"}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {model.propertyApproved ? (
                <span className="rounded-full bg-success-50 px-2 py-0.5 text-[11px] font-medium text-success-700">
                  Approved
                </span>
              ) : null}
              {model.propertyWebsiteState === "PUBLISHED" ? (
                <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[11px] font-medium text-ink-700">
                  Published
                </span>
              ) : null}
            </div>
          </div>
        </div>
        {model.siblingAuctions.length > 0 ? (
          <div className="mt-4 border-t border-ink-200 pt-4">
            <p className="text-[11px] font-medium tracking-wide text-ink-500 uppercase">
              Other auctions
            </p>
            <ul className="mt-2 grid gap-2">
              {model.siblingAuctions.map((row) => (
                <li key={row.auctionId}>
                  <Link
                    href={`/admin/auctions/${row.publicId}`}
                    className="text-sm font-medium text-brand hover:underline"
                  >
                    {row.reference}
                  </Link>
                  <p className="text-xs text-ink-500">
                    {formatCatalogueDate(row.startsAt)} ·{" "}
                    {row.status === "CLOSED"
                      ? "Closed, unsold"
                      : auctionStatusLabel(row.status)}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
      {openImage && gallery.length > 0 ? (
        <MediaLightbox
          images={gallery}
          initialIndex={0}
          onClose={() => setOpenImage(false)}
        />
      ) : null}
    </>
  );
}

export function AuctionLeadsPlaceholder() {
  return (
    <section className="rounded-xl border border-ink-200 bg-white p-8 text-center">
      <p className="text-sm font-medium text-ink-800">Leads</p>
      <p className="mt-2 text-sm text-ink-500">
        Buyer leads for this auction will appear here.
      </p>
    </section>
  );
}
