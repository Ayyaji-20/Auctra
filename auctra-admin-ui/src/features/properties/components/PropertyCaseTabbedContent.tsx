"use client";

import { useState } from "react";
import {
  UpdateOfPropertyNotice,
  updateOfProperty,
} from "@/features/catalogue/components/UpdateOfPropertyNotice";
import { PropertyDetailTabBar } from "@/features/catalogue/components/PropertyDetailTabBar";
import type { PropertyDetailTab } from "@/features/catalogue/lib/property-detail-tabs";
import {
  PropertyAuctionFactsCard,
  PropertyAuctionTable,
  PropertyFactsCard,
  PropertyOwnerFactsCard,
} from "@/features/record-detail/components/property-detail-panels";
import { ImageViewer, MediaLightbox } from "@/features/review/components/ImageViewer";
import { MediaUploadButton } from "@/features/review/components/MediaUploadButton";
import { PropertyApprovalSidebar } from "@/features/review/components/ReviewApprovalPanel";
import { subjectReviewActivity } from "@/features/approval/lib/subject-activity";
import { SubjectReviewActivity } from "@/features/approval/components/SubjectReviewActivity";
import { ReviewDocuments } from "@/features/review/components/ReviewDocuments";
import { ReviewAuctionFields } from "@/features/review/components/ReviewAuctionFields";
import { ReviewPropertyFields } from "@/features/review/components/ReviewPropertyFields";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import {
  auctionFactsFromReviewCase,
  auctionRowsFromReviewCase,
  ownerFactsFromReviewCase,
  propertyFactsFromReviewCase,
} from "@/features/record-detail/lib/property-detail-model";
import {
  formatMediaManageLabel,
  reviewCaseMediaCounts,
} from "@/features/review/lib/media-counts";

type PropertyCaseTabbedContentProps = {
  detail: ReviewCaseDetail;
  activeTab: PropertyDetailTab;
  onTabChange: (tab: PropertyDetailTab) => void;
};

function PropertyImagePreviewCard({
  detail,
  onManage,
  imageCount,
  documentCount,
}: {
  detail: ReviewCaseDetail;
  onManage: () => void;
  imageCount: number;
  documentCount: number;
}) {
  const images = detail.images ?? [];
  const preview = images.slice(0, 4);
  const imagesWithUrls = images.filter((image) => Boolean(image.url));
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
            {preview.map((image, index) => {
              const galleryIndex = imagesWithUrls.findIndex(
                (item) => item.url === image.url,
              );

              return (
                <button
                  key={`${image.checksumSha256 ?? image.fileName}-${index}`}
                  type="button"
                  onClick={() => {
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
                      {image.label || image.fileName}
                    </span>
                  )}
                  {index === 0 ? (
                    <span className="absolute top-2 left-2 rounded bg-brand px-1.5 py-0.5 text-[10px] font-semibold text-white uppercase">
                      Cover
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </section>
      {openIndex !== null && imagesWithUrls[openIndex] ? (
        <MediaLightbox
          images={imagesWithUrls}
          initialIndex={openIndex}
          onClose={() => setOpenIndex(null)}
        />
      ) : null}
    </>
  );
}

function PropertyMediaTab({
  detail,
  editMode,
  imageCount,
}: {
  detail: ReviewCaseDetail;
  editMode: boolean;
  imageCount: number;
}) {
  const images = detail.images ?? [];
  const documents = detail.documents ?? [];

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-xl border border-ink-200 bg-white p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink-800">
            Images ({imageCount})
          </h2>
          {editMode ? (
            <MediaUploadButton
              assetKind="PHOTO"
              accept="image/jpeg,image/png,image/webp"
              label="Upload image"
            />
          ) : null}
        </div>
        <ImageViewer images={images} />
      </section>
      <ReviewDocuments documents={documents} />
    </div>
  );
}

/** Tabbed property body for a review case opened from Properties. */
export function PropertyCaseTabbedContent({
  detail,
  activeTab,
  onTabChange,
}: PropertyCaseTabbedContentProps) {
  const { editMode } = useReviewDraft();
  const { imageCount, documentCount, mediaCount } =
    reviewCaseMediaCounts(detail);
  const auction = detail.mergedDraft?.auction;
  const auctionCount =
    auction?.auctionStartsAt || auction?.reservePrice?.amount ? 1 : 0;

  function renderTabPanel() {
    if (activeTab === "activity")
      return <SubjectReviewActivity detail={detail} kind="PROPERTY" />;
    if (editMode) {
      switch (activeTab) {
        case "auctions":
          return (
            <section className="rounded-xl border border-ink-200 bg-white p-5">
              <ReviewAuctionFields />
            </section>
          );
        case "media":
          return (
            <PropertyMediaTab
              detail={detail}
              editMode
              imageCount={imageCount}
            />
          );
        default:
          return (
            <section className="rounded-xl border border-ink-200 bg-white p-5">
              <ReviewPropertyFields />
            </section>
          );
      }
    }

    const owner = ownerFactsFromReviewCase(detail);
    switch (activeTab) {
      case "auctions":
        return (
          <div className="flex flex-col gap-6">
            <PropertyAuctionFactsCard
              facts={auctionFactsFromReviewCase(detail)}
            />
            <PropertyAuctionTable rows={auctionRowsFromReviewCase(detail)} />
          </div>
        );
      case "media":
        return (
          <PropertyMediaTab
            detail={detail}
            editMode={false}
            imageCount={imageCount}
          />
        );
      default:
        return (
          <div className="flex flex-col gap-6">
            <PropertyFactsCard facts={propertyFactsFromReviewCase(detail)} />
            {owner ? <PropertyOwnerFactsCard owner={owner} /> : null}
            <PropertyImagePreviewCard
              detail={detail}
              imageCount={imageCount}
              documentCount={documentCount}
              onManage={() => onTabChange("media")}
            />
            <PropertyAuctionTable rows={auctionRowsFromReviewCase(detail)} />
          </div>
        );
    }
  }

  return (
    <div className="mt-2 flex flex-col gap-6">
      <UpdateOfPropertyNotice property={updateOfProperty(detail)} />
      <PropertyDetailTabBar
        active={activeTab}
        onChange={onTabChange}
        counts={{ auctions: auctionCount, media: mediaCount }}
        includeActivity
        activityCount={subjectReviewActivity(detail, "PROPERTY").count}
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div>{renderTabPanel()}</div>
        {activeTab === "overview" ? (
          <PropertyApprovalSidebar detail={detail} showFeedback={false} />
        ) : (
          <div className="hidden xl:block" />
        )}
      </div>
    </div>
  );
}
