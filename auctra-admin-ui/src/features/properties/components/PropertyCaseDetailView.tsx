"use client";

import { useState } from "react";
import { PropertyCaseApprovalDialogs } from "@/features/properties/components/PropertyCaseApprovalDialogs";
import { PropertyCaseEditFooter } from "@/features/properties/components/PropertyCaseEditFooter";
import { PropertyCaseHeader } from "@/features/properties/components/PropertyCaseHeader";
import { PropertyCaseTabbedContent } from "@/features/properties/components/PropertyCaseTabbedContent";
import type { PropertyDetailTab } from "@/features/catalogue/lib/property-detail-tabs";
import { ReviewDraftProvider } from "@/features/review/components/ReviewDraftProvider";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import type { AccessGroup } from "@/lib/api/types/session";
import type { OperationsReferenceData } from "@/lib/reference-data";
import { workspaceExitHref } from "@/features/review/lib/approval-workspace";

import type { RecordNavigation as Navigation } from "@/lib/navigation/record-navigation";
import { RecordScreenLayout } from "@/components/layout/RecordScreenLayout";

type PropertyCaseDetailViewProps = {
  detail: ReviewCaseDetail;
  permissions: string[];
  groups: AccessGroup[];
  referenceData: OperationsReferenceData;
  listTab?: string;
  returnTo?: string;
  queueNav?: Navigation | null;
};

/** Review case under Properties — mock 15 layout with tabs. */
export function PropertyCaseDetailView({
  detail,
  permissions,
  groups,
  referenceData,
  listTab,
  returnTo,
  queueNav,
}: PropertyCaseDetailViewProps) {
  const backHref = returnTo ?? workspaceExitHref("properties", listTab);

  return (
    <ReviewDraftProvider
      detail={detail}
      permissions={permissions}
      groups={groups}
      referenceData={referenceData}
      workspaceFrom="properties"
      workspaceTab={listTab}
      returnTo={returnTo}
    >
      <PropertyCasePageContent
        detail={detail}
        backHref={backHref}
        queueNav={queueNav}
      />
    </ReviewDraftProvider>
  );
}

function PropertyCasePageContent({
  detail,
  backHref,
  queueNav,
}: {
  detail: ReviewCaseDetail;
  backHref: string;
  queueNav?: Navigation | null;
}) {
  const [rejectOpen, setRejectOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<PropertyDetailTab>("overview");

  return (
    <>
      <RecordScreenLayout
        header={
          <PropertyCaseHeader
            detail={detail}
            backHref={backHref}
            onRejectOpen={() => setRejectOpen(true)}
            onRequestOpen={() => setRequestOpen(true)}
            queueNav={queueNav}
          />
        }
        footer={<PropertyCaseEditFooter />}
      >
        <div className="flex flex-col gap-6 px-4 py-6 md:px-6">
          <PropertyCaseTabbedContent
            detail={detail}
            activeTab={activeTab}
            onTabChange={setActiveTab}
          />
        </div>
      </RecordScreenLayout>
      <PropertyCaseApprovalDialogs
        rejectOpen={rejectOpen}
        onRejectOpenChange={setRejectOpen}
        requestOpen={requestOpen}
        onRequestOpenChange={setRequestOpen}
      />
    </>
  );
}
