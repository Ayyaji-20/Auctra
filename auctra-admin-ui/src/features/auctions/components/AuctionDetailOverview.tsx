"use client";

import Link from "next/link";
import { PropertyPublicationMenu } from "@/features/properties/components/PropertyPublicationMenu";
import { useState } from "react";
import { CatalogueDocumentCards } from "@/features/catalogue/components/CatalogueDocumentCards";
import type {
  CataloguePropertyDetail,
  CatalogueAssetPreview,
} from "@/lib/api/types/catalogue";
import { AuctionDetailHeader } from "@/features/auctions/components/AuctionDetailHeader";
import {
  AuctionDetailMetrics,
  AuctionDetailsCard,
  AuctionLeadsPlaceholder,
  AuctionPropertyCard,
} from "@/features/record-detail/components/AuctionDetailPanels";
import { AuctionApprovalsCard } from "@/features/record-detail/components/AuctionApprovalsCard";
import { AuctionDetailTabBar } from "@/features/auctions/components/AuctionDetailTabBar";
import type { AuctionDetailTab } from "@/features/auctions/lib/auction-detail-tabs";
import type { CatalogueAuctionDetail } from "@/lib/api/types/catalogue";
import { auctionDetailFromCatalogue } from "@/features/record-detail/lib/auction-detail-model";
import { auctionStatusLabel } from "@/features/catalogue/lib/format";

import type { RecordNavigation as Navigation } from "@/lib/navigation/record-navigation";
import { RecordScreenLayout } from "@/components/layout/RecordScreenLayout";

type AuctionDetailOverviewProps = {
  auction: CatalogueAuctionDetail;
  property?: CataloguePropertyDetail | null;
  canPublish?: boolean;
  propertyCoverUrl?: string | null;
  documents?: CatalogueAssetPreview[];
  backHref: string;
  queueNav?: Navigation | null;
};

/** Approved catalogue auction — mock 17 header + tabbed body. */
export function AuctionDetailOverview({
  auction,
  property,
  canPublish = false,
  propertyCoverUrl = null,
  documents = [],
  backHref,
  queueNav,
}: AuctionDetailOverviewProps) {
  const [activeTab, setActiveTab] = useState<AuctionDetailTab>("overview");
  const model = auctionDetailFromCatalogue(
    auction,
    auction.overallApproval.completed < auction.overallApproval.total
      ? "Pending review"
      : auctionStatusLabel(auction.status),
    propertyCoverUrl,
  );

  return (
    <RecordScreenLayout
      header={
        <AuctionDetailHeader
          model={model}
          backHref={backHref}
          queueNav={queueNav}
          actions={
            canPublish &&
            property &&
            property.overallApproval.total > 0 &&
            property.overallApproval.completed >=
              property.overallApproval.total &&
            (property.publishingStatus !== "PUBLISHED" ||
              property.updateReady) ? (
              property.publicationAuction?.auctionId === auction.auctionId ? (
                <PropertyPublicationMenu
                  propertyId={property.propertyId}
                  publicId={property.publicId}
                  version={property.version}
                  websiteState={property.websiteState}
                  publishingStatus={property.publishingStatus ?? undefined}
                  reviewCase={property.publicationReviewCase}
                  updateReady={property.updateReady}
                  unpublishReasonCodes={[]}
                  publicationOnly
                  summary={{
                    propertyTitle: property.title,
                    propertyReference: property.reference,
                    auction: property.publicationAuction,
                  }}
                />
              ) : (
                <Link
                  href={"/admin/properties/" + property.publicId}
                  className="text-sm font-medium text-brand underline"
                >
                  View property publication
                </Link>
              )
            ) : null
          }
        />
      }
      bodyClassName="px-4 py-5 md:px-6"
    >
      <div className="flex flex-col gap-4">
        <AuctionDetailTabBar
          active={activeTab}
          onChange={setActiveTab}
          counts={{
            approvalCompleted: model.approvalCompleted,
            approvalTotal: model.approvalTotal,
            leads: model.leadCount,
          }}
        />
        {activeTab === "overview" ? (
          <>
            <AuctionDetailMetrics model={model} />
            <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_280px]">
              <div className="flex flex-col gap-6">
                <AuctionDetailsCard model={model} />
                {documents.length > 0 ? (
                  <CatalogueDocumentCards
                    documents={documents}
                    auctionId={model.sourceAuctionId}
                    only="auction"
                  />
                ) : null}
              </div>
              <aside className="flex flex-col gap-4">
                <AuctionPropertyCard model={model} />
                <AuctionApprovalsCard model={model} />
              </aside>
            </div>
          </>
        ) : null}
        {activeTab === "approvals" ? (
          <AuctionApprovalsCard model={model} />
        ) : null}
        {activeTab === "leads" ? <AuctionLeadsPlaceholder /> : null}
      </div>
    </RecordScreenLayout>
  );
}
