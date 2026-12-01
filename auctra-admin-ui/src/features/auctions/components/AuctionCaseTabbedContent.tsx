"use client";

import { useState } from "react";
import { UpdateOfPropertyNotice } from "@/features/catalogue/components/UpdateOfPropertyNotice";
import type { AuctionDetailTab } from "@/features/auctions/lib/auction-detail-tabs";
import { AuctionDetailTabBar } from "@/features/auctions/components/AuctionDetailTabBar";
import {
  AuctionDetailMetrics,
  AuctionDetailsCard,
  AuctionLeadsPlaceholder,
  AuctionPropertyCard,
} from "@/features/record-detail/components/AuctionDetailPanels";
import { AuctionApprovalsCard } from "@/features/record-detail/components/AuctionApprovalsCard";
import { ReviewDocumentCard } from "@/features/review/components/ReviewDocuments";
import {
  groupSubjectDocuments,
  reviewPdfDocuments,
} from "@/lib/documents";
import { ReviewAuctionFields } from "@/features/review/components/ReviewAuctionFields";
import { subjectReviewActivity } from "@/features/approval/lib/subject-activity";
import { SubjectReviewActivity } from "@/features/approval/components/SubjectReviewActivity";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import type { AuctionDetailModel } from "@/features/record-detail/lib/auction-detail-model";

type AuctionCaseTabbedContentProps = {
  detail: ReviewCaseDetail;
  model: AuctionDetailModel;
};

/** Tabbed auction body for a review case opened from Auctions. */
export function AuctionCaseTabbedContent({
  detail,
  model,
}: AuctionCaseTabbedContentProps) {
  const { editMode } = useReviewDraft();
  const [activeTab, setActiveTab] = useState<AuctionDetailTab>("overview");
  // Auction screens list only the auction's own documents.
  const auctionDocuments = groupSubjectDocuments(
    reviewPdfDocuments(detail.documents ?? []),
    model.sourceAuctionId,
  ).auction;

  return (
    <div className="mt-2 flex flex-col gap-4">
      <UpdateOfPropertyNotice property={model.updateOf} />
      <AuctionDetailTabBar
        includeReviewTabs
        activityCount={subjectReviewActivity(detail, "AUCTION").count}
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
              {editMode ? (
                <ReviewAuctionFields />
              ) : (
                <>
                  <AuctionDetailsCard model={model} />
                </>
              )}
            </div>
            <aside className="flex flex-col gap-4">
              <AuctionPropertyCard model={model} />
              <AuctionApprovalsCard
                model={model}
                showFeedback={model.approvalOutcome === "rejected"}
              />
            </aside>
          </div>
        </>
      ) : null}
      {activeTab === "media" ? (
        <ReviewDocumentCard
          title="Auction documents"
          documents={auctionDocuments}
        />
      ) : null}
      {activeTab === "activity" ? (
        <SubjectReviewActivity detail={detail} kind="AUCTION" />
      ) : null}
      {activeTab === "approvals" ? (
        <AuctionApprovalsCard model={model} />
      ) : null}
      {activeTab === "leads" ? <AuctionLeadsPlaceholder /> : null}
    </div>
  );
}
