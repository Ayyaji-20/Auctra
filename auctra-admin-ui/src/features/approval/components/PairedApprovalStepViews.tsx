"use client";

import { useState } from "react";
import {
  WorkspaceSignoffsSidebar,
} from "@/features/approval/components/WorkspaceSignoffsSidebar";
import {
  subjectReviewActivity,
} from "@/features/approval/lib/subject-activity";
import {
  SubjectReviewActivity,
} from "@/features/approval/components/SubjectReviewActivity";
import {
  RecordDetailTabs,
} from "@/features/catalogue/components/RecordDetailTabs";
import {
  useReviewDraft,
} from "@/features/review/components/ReviewDraftProvider";
import {
  ReviewPropertyFields,
} from "@/features/review/components/ReviewPropertyFields";
import {
  ReviewAuctionFields,
} from "@/features/review/components/ReviewAuctionFields";
import {
  ReviewDocumentCard,
} from "@/features/review/components/ReviewDocuments";
import { groupSubjectDocuments } from "@/lib/documents";
import { ImageViewer } from "@/features/review/components/ImageViewer";
import {
  MediaUploadButton,
} from "@/features/review/components/MediaUploadButton";
import {
  PropertyDetailTabBar,
} from "@/features/catalogue/components/PropertyDetailTabBar";
import type {
  PropertyDetailTab,
} from "@/features/catalogue/lib/property-detail-tabs";
import {
  PropertyFactsCard,
  PropertyOwnerFactsCard,
} from "@/features/record-detail/components/property-detail-panels";
import {
  AuctionDetailMetrics,
  AuctionDetailsCard,
} from "@/features/record-detail/components/AuctionDetailPanels";
import type { ReviewCaseApprovalWorkspace } from "@/lib/api/types/approval";
import {
  ownerFactsFromReviewCase,
  ownerHasData,
  propertyFactsFromReviewCase,
} from "@/features/record-detail/lib/property-detail-model";
import {
  auctionDetailFromCase,
} from "@/features/record-detail/lib/auction-detail-model";
import {
  isPhotoDocument,
  propertyPhotos,
} from "@/features/approval/lib/wizard-media";

export function PropertyStepView({
  workspace,
}: {
  workspace: ReviewCaseApprovalWorkspace;
}) {
  const { editMode } = useReviewDraft();
  const [activeTab, setActiveTab] = useState<PropertyDetailTab>("overview");
  const propDocs = workspace.workspace.documents.property;
  const unassignedDocs = workspace.workspace.documents.unassigned;

  // Real facts from the active review case
  const propertyFacts = propertyFactsFromReviewCase(workspace);
  const ownerFacts = ownerFactsFromReviewCase(workspace);
  const hasOwner = Boolean(ownerFacts && ownerHasData(ownerFacts));
  const images = propertyPhotos(workspace);
  const propPdfDocs = propDocs.filter((d) => !isPhotoDocument(d));
  const unassignedPdfDocs = unassignedDocs.filter((d) => !isPhotoDocument(d));

  return (
    <div>
      <PropertyDetailTabBar
        active={activeTab}
        onChange={setActiveTab}
        visibleTabs={["overview", "media"]}
        includeActivity
        activityCount={
          subjectReviewActivity(workspace, "PROPERTY", workspace).count
        }
        counts={{
          auctions: 0,
          media: images.length + propPdfDocs.length + unassignedPdfDocs.length,
        }}
      />
      <div
        className={
          editMode
            ? "mt-5 min-w-0"
            : "mt-5 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_360px]"
        }
      >
        <div className="min-w-0 space-y-5">
          {activeTab === "overview" ? (
            editMode ? (
              <ReviewPropertyFields showAssetClass={false} />
            ) : (
              <>
                <PropertyFactsCard facts={propertyFacts} />
                {hasOwner && ownerFacts ? (
                  <PropertyOwnerFactsCard owner={ownerFacts} />
                ) : null}
              </>
            )
          ) : activeTab === "activity" ? (
            <SubjectReviewActivity
              detail={workspace}
              workspace={workspace}
              kind="PROPERTY"
            />
          ) : (
            <>
              <section className="rounded-xl border border-ink-200 bg-white p-5">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink-800">
                    Property photos ({images.length})
                  </h3>
                  {editMode ? (
                    <MediaUploadButton assetKind="PHOTO" accept="image/*" />
                  ) : null}
                </div>
                <ImageViewer
                  images={images.map((image) => ({
                    ...image,
                    label: image.label ?? "Property photo",
                  }))}
                  gridClassName="grid-cols-2 sm:grid-cols-4"
                />
              </section>
              <ReviewDocumentCard
                title="Property documents"
                documents={propPdfDocs.map((doc) => ({
                  ...doc,
                  fileName: doc.originalFilename,
                }))}
                allowUpload={editMode}
                readOnly={!editMode}
              />
              {unassignedPdfDocs.length ? (
                <ReviewDocumentCard
                  title="Unassigned documents"
                  documents={unassignedPdfDocs.map((doc) => ({
                    ...doc,
                    fileName: doc.originalFilename,
                  }))}
                  readOnly={!editMode}
                />
              ) : null}
            </>
          )}
        </div>
        {!editMode ? (
          <WorkspaceSignoffsSidebar workspace={workspace} showNotices={false} />
        ) : null}
      </div>
    </div>
  );
}

export function AuctionStepView({
  workspace,
}: {
  workspace: ReviewCaseApprovalWorkspace;
}) {
  const { editMode } = useReviewDraft();

  const sourceAuctionId = workspace.mergedDraft.auction?.sourceAuctionId;
  const auctionDocs = sourceAuctionId
    ? groupSubjectDocuments(
        [
          ...workspace.workspace.documents.property,
          ...workspace.workspace.documents.auction,
        ],
        sourceAuctionId,
      ).auction
    : workspace.workspace.documents.auction;
  // Real auction detail model
  const statusLabel =
    workspace.reviewCase.status === "APPROVED"
      ? "Approved"
      : workspace.reviewCase.awaitingPublish
        ? "Approved · awaiting publish"
        : "Awaiting approval";
  const model = auctionDetailFromCase(workspace, statusLabel);

  const [activeTab, setActiveTab] = useState<"overview" | "media" | "activity">(
    "overview",
  );
  return (
    <div>
      <RecordDetailTabs
        active={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: "overview", label: "Overview" },
          { id: "media", label: "Documents", count: auctionDocs.length },
          {
            id: "activity",
            label: "Activity",
            count: subjectReviewActivity(workspace, "AUCTION", workspace).count,
            countBadge: true,
          },
        ]}
      />
      <div
        className={
          editMode
            ? "mt-5 min-w-0"
            : "mt-5 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_360px]"
        }
      >
        <div className="min-w-0 space-y-5">
          {activeTab === "activity" ? (
            <SubjectReviewActivity
              detail={workspace}
              workspace={workspace}
              kind="AUCTION"
            />
          ) : activeTab === "overview" ? (
            editMode ? (
              <ReviewAuctionFields />
            ) : (
              <>
                <AuctionDetailMetrics model={model} />
                <AuctionDetailsCard model={model} />
              </>
            )
          ) : (
            <ReviewDocumentCard
              title="Auction documents"
              documents={auctionDocs.map((doc) => ({
                ...doc,
                fileName: doc.originalFilename,
              }))}
              readOnly
            />
          )}
        </div>
        {!editMode ? (
          <WorkspaceSignoffsSidebar workspace={workspace} showNotices={false} />
        ) : null}
      </div>
    </div>
  );
}

// Review both subjects before recording a sign-off.
