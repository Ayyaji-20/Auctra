"use client";

import { useState } from "react";
import { CatalogueDocumentCards } from "@/features/catalogue/components/CatalogueDocumentCards";
import { CheckCircle2, Clock, Download, Eye } from "lucide-react";
import { PropertyDetailTabBar } from "@/features/catalogue/components/PropertyDetailTabBar";
import { MediaLightbox } from "@/features/review/components/ImageViewer";
import type { PropertyDetailTab } from "@/features/catalogue/lib/property-detail-tabs";
import {
  PropertyAuctionFactsCard,
  PropertyAuctionTable,
  PropertyFactsCard,
  PropertyOwnerFactsCard,
} from "@/features/record-detail/components/property-detail-panels";
import type { CataloguePropertyDetail } from "@/lib/api/types/catalogue";
import {
  auctionFactsFromLinkedAuction,
  auctionRowsFromCatalogue,
  ownerFactsFromCatalogue,
  propertyFactsFromCatalogue,
} from "@/features/record-detail/lib/property-detail-model";
import { downloadFile } from "@/lib/download";
import { formatMediaManageLabel } from "@/features/review/lib/media-counts";

type PropertyCatalogTabbedContentProps = {
  property: CataloguePropertyDetail;
};

function PropertyCatalogImagePreview({
  property,
  onManage,
  imageCount,
  documentCount,
}: {
  property: CataloguePropertyDetail;
  onManage: () => void;
  imageCount: number;
  documentCount: number;
}) {
  const preview = property.images.slice(0, 4);
  const gallery = property.images.filter((image) => Boolean(image.url));
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  return (
    <>
      <section className="rounded-xl border border-ink-200 bg-white p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink-800">Images</h2>
          <button
            type="button"
            onClick={onManage}
            className="text-sm font-medium text-brand hover:underline"
          >
            Manage ({formatMediaManageLabel(imageCount, documentCount)})
          </button>
        </div>
        {preview.length === 0 ? (
          <p className="mt-3 text-sm text-ink-500">No images.</p>
        ) : (
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {preview.map((image, index) => (
              <button
                key={`${image.url ?? image.fileName}-${index}`}
                type="button"
                onClick={() => {
                  const galleryIndex = gallery.findIndex(
                    (item) => item.url === image.url,
                  );
                  if (galleryIndex >= 0) {
                    setOpenIndex(galleryIndex);
                  }
                }}
                className="relative aspect-[4/3] cursor-pointer overflow-hidden rounded-lg border border-ink-200 bg-ink-100 text-left transition hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
              >
                {image.url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={image.url}
                    alt={image.fileName}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="flex h-full items-center justify-center text-xs text-ink-500">
                    {image.fileName}
                  </span>
                )}
                {index === 0 ? (
                  <span className="absolute top-2 left-2 rounded bg-brand px-1.5 py-0.5 text-[10px] font-semibold text-white uppercase">
                    Cover
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        )}
      </section>
      {openIndex !== null && gallery[openIndex] ? (
        <MediaLightbox
          images={gallery}
          initialIndex={openIndex}
          onClose={() => setOpenIndex(null)}
        />
      ) : null}
    </>
  );
}

function PropertyCatalogMediaTab({
  property,
}: {
  property: CataloguePropertyDetail;
}) {
  const imagesWithUrls = property.images.filter((image) => Boolean(image.url));
  const [openImageIndex, setOpenImageIndex] = useState<number | null>(null);

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-xl border border-ink-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-ink-800">
          Images ({property.images.length})
        </h2>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {property.images.length === 0 ? (
            <p className="col-span-full text-sm text-ink-500">No images.</p>
          ) : (
            property.images.map((image, index) => {
              const galleryIndex = imagesWithUrls.findIndex(
                (item) => item.url === image.url,
              );
              return (
                <div
                  key={`${image.url ?? image.fileName}-${index}`}
                  className="group relative"
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (galleryIndex >= 0) {
                        setOpenImageIndex(galleryIndex);
                      }
                    }}
                    className="block aspect-[4/3] w-full cursor-pointer overflow-hidden rounded-lg border border-ink-200 bg-ink-100 transition hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
                  >
                    {image.url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={image.url}
                        alt={image.fileName}
                        className="h-full w-full object-cover"
                      />
                    ) : null}
                  </button>
                  {image.url ? (
                    <div className="absolute top-2 right-2 flex gap-1 opacity-0 transition group-hover:opacity-100">
                      <a
                        href={image.url}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-md border border-ink-300 bg-white p-1.5 text-ink-700 shadow-sm"
                        aria-label={`View ${image.fileName}`}
                      >
                        <Eye className="size-4" />
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          void downloadFile(image.url!, image.fileName)
                        }
                        className="rounded-md border border-ink-300 bg-white p-1.5 text-ink-700 shadow-sm"
                        aria-label={`Download ${image.fileName}`}
                      >
                        <Download className="size-4" />
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </section>
      {openImageIndex !== null && imagesWithUrls[openImageIndex] ? (
        <MediaLightbox
          images={imagesWithUrls}
          initialIndex={openImageIndex}
          onClose={() => setOpenImageIndex(null)}
        />
      ) : null}
      <CatalogueDocumentCards documents={property.documents} />
    </div>
  );
}

function PropertyCatalogSidebar({
  property,
}: {
  property: CataloguePropertyDetail;
}) {
  const seenNames = new Set<string>();
  const steps = (property.approvalSteps ?? []).filter((step) => {
    if (seenNames.has(step.name)) {
      return false;
    }
    seenNames.add(step.name);
    return true;
  });
  const completed = steps.filter((step) => step.status === "APPROVED").length;
  const total = steps.length;
  const isComplete = total > 0 && completed === total;
  const progressPercent =
    total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;

  return (
    <div className="flex flex-col gap-4">
      <aside className="rounded-xl border border-ink-200 bg-white p-5 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink-800">Approvals</h2>
          {total > 0 ? (
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                isComplete
                  ? "bg-success-50 text-success-700"
                  : "bg-ink-100 text-ink-700"
              }`}
            >
              {completed} of {total}
            </span>
          ) : null}
        </div>
        {total > 0 ? (
          <>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  isComplete ? "bg-success-700" : "bg-brand"
                }`}
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <ul className="mt-4 divide-y divide-ink-100">
              {steps.map((step, idx) => {
                const isApproved = step.status === "APPROVED";
                return (
                  <li
                    key={idx}
                    className="flex items-start justify-between gap-3 py-3 first:pt-1 last:pb-0"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div
                        className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ${
                          isApproved
                            ? "bg-success-50 text-success-700"
                            : "bg-ink-100 text-ink-500"
                        }`}
                      >
                        {isApproved ? (
                          <CheckCircle2 className="size-3.5" />
                        ) : (
                          <Clock className="size-3.5" />
                        )}
                      </div>

                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink-800 leading-tight">
                          {step.name}
                        </p>
                        {step.decidedByName ? (
                          <p className="mt-0.5 text-xs text-ink-600">
                            Approved by <span className="font-medium text-ink-800">{step.decidedByName}</span>
                          </p>
                        ) : null}
                      </div>
                    </div>

                    {!isApproved ? (
                      <span className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium leading-none bg-warning-50 text-warning-700">
                        Pending
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>

            <div className="mt-4 border-t border-ink-100 pt-3">
              <p className="text-xs text-ink-500 flex items-center gap-1.5">
                {isComplete ? (
                  <>
                    <CheckCircle2 className="size-3.5 text-success-700 shrink-0" />
                    <span>All {total} approvals granted — ready for publishing.</span>
                  </>
                ) : (
                  <>
                    <Clock className="size-3.5 text-ink-400 shrink-0" />
                    <span>Publishes once all {total} approvals are granted.</span>
                  </>
                )}
              </p>
            </div>
          </>
        ) : (
          <p className="mt-3 text-xs text-ink-500">No approval steps completed.</p>
        )}
      </aside>
    </div>
  );
}

/** Tabbed read-only body for an approved catalogue property. */
export function PropertyCatalogTabbedContent({
  property,
}: PropertyCatalogTabbedContentProps) {
  const [activeTab, setActiveTab] = useState<PropertyDetailTab>("overview");
  const imageCount = property.images.length;
  const documentCount = property.documents.length;
  const mediaCount = imageCount + documentCount;
  const auctionCards = property.linkedAuctions.map((auction) => ({
    key: auction.auctionId,
    facts: auctionFactsFromLinkedAuction(
      auction,
      property.source.sourceUrl,
      property.source.sourceCode,
    ),
  }));
  const auctionRows = auctionRowsFromCatalogue(property.linkedAuctions);

  function renderPanel() {
    switch (activeTab) {
      case "auctions":
        return (
          <div className="flex flex-col gap-6">
            {auctionCards.length === 0 ? (
              <PropertyAuctionFactsCard facts={null} />
            ) : (
              auctionCards.map((card) => (
                <PropertyAuctionFactsCard key={card.key} facts={card.facts} />
              ))
            )}
            <PropertyAuctionTable rows={auctionRows} />
          </div>
        );
      case "media":
        return <PropertyCatalogMediaTab property={property} />;
      default:
        return (
          <div className="flex flex-col gap-6">
            <PropertyFactsCard facts={propertyFactsFromCatalogue(property)} />
            <PropertyOwnerFactsCard owner={ownerFactsFromCatalogue(property)} />
            <PropertyCatalogImagePreview
              property={property}
              imageCount={imageCount}
              documentCount={documentCount}
              onManage={() => setActiveTab("media")}
            />
            <PropertyAuctionTable rows={auctionRows} />
          </div>
        );
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <PropertyDetailTabBar
        active={activeTab}
        onChange={setActiveTab}
        counts={{
          auctions: property.linkedAuctionCount,
          media: mediaCount,
        }}
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div>{renderPanel()}</div>
        {activeTab === "overview" ? (
          <PropertyCatalogSidebar property={property} />
        ) : (
          <div className="hidden xl:block" />
        )}
      </div>
    </div>
  );
}
