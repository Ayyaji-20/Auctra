"use client";

import { AuctionCaseHeader } from "@/features/auctions/components/AuctionCaseHeader";
import { AuctionCaseTabbedContent } from "@/features/auctions/components/AuctionCaseTabbedContent";
import { AuctionCaseEditFooter } from "@/features/auctions/components/AuctionCaseEditFooter";
import { ReviewDraftProvider } from "@/features/review/components/ReviewDraftProvider";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import type { AccessGroup } from "@/lib/api/types/session";
import { auctionDetailFromCase } from "@/features/record-detail/lib/auction-detail-model";
import { workspaceExitHref } from "@/features/review/lib/approval-workspace";
import type { OperationsReferenceData } from "@/lib/reference-data";

import type { RecordNavigation as Navigation } from "@/lib/navigation/record-navigation";
import { RecordScreenLayout } from "@/components/layout/RecordScreenLayout";

type AuctionCaseDetailViewProps = {
  detail: ReviewCaseDetail;
  permissions: string[];
  groups: AccessGroup[];
  referenceData: OperationsReferenceData;
  statusLabel: string;
  listTab?: string;
  returnTo?: string;
  queueNav?: Navigation | null;
};

/** Review case under Auctions — mock 17 layout with tabs. */
export function AuctionCaseDetailView({
  detail,
  permissions,
  groups,
  referenceData,
  statusLabel,
  listTab,
  returnTo,
  queueNav,
}: AuctionCaseDetailViewProps) {
  const backHref = returnTo ?? workspaceExitHref("auctions", listTab);
  const model = auctionDetailFromCase(detail, statusLabel);

  return (
    <ReviewDraftProvider
      detail={detail}
      permissions={permissions}
      groups={groups}
      referenceData={referenceData}
      workspaceFrom="auctions"
      workspaceTab={listTab}
      returnTo={returnTo}
    >
      <RecordScreenLayout
        header={
          <AuctionCaseHeader
            model={model}
            backHref={backHref}
            queueNav={queueNav}
          />
        }
        footer={<AuctionCaseEditFooter />}
      >
        <div className="flex flex-col gap-6 px-4 py-6 md:px-6">
          <AuctionCaseTabbedContent detail={detail} model={model} />
        </div>
      </RecordScreenLayout>
    </ReviewDraftProvider>
  );
}
