import type { Metadata } from "next";
import { AuctionCaseDetailView } from "@/features/auctions/components/AuctionCaseDetailView";
import { PairedApprovalWizard } from "@/features/approval/components/PairedApprovalWizard";
import { CatalogueUnauthorized } from "@/features/catalogue/components/CatalogueUnauthorized";
import { failedPage } from "@/components/shared/failed-page";
import { SessionUnavailable } from "@/components/shared/SessionUnavailable";
import { loadResult } from "@/lib/api/load-result";
import { getOperationsReferenceData } from "@/lib/api/resources/reference-data";
import { loadApprovalCaseView } from "@/features/approval/lib/approval-case-view";
import { getSessionAccess } from "@/lib/api/server-session";
import { resolveReturnTo } from "@/lib/navigation/return-to";
import { catalogueWorkflowNavigation } from "@/features/catalogue/lib/workflow-navigation";
import { workspaceExitHref } from "@/features/review/lib/approval-workspace";
import {
  canAccessCatalogue,
  canApproveCandidates,
  canReviewCandidates,
} from "@/lib/auth/permissions";

export const metadata: Metadata = {
  title: "Auction",
};

type AuctionCasePageProps = {
  params: Promise<{ reviewCaseId: string }>;
  searchParams: Promise<{ tab?: string; returnTo?: string }>;
};

/** Pending catalogue case opened from Auctions — stays in catalogue chrome. */
export default async function AuctionCasePage({
  params,
  searchParams,
}: AuctionCasePageProps) {
  const { reviewCaseId } = await params;
  const query = await searchParams;
  const listTab = query.tab === "rejected" ? "rejected" : undefined;
  const returnTo = resolveReturnTo(
    query.returnTo,
    workspaceExitHref("auctions", listTab),
  );
  const session = await getSessionAccess();
  if (session.status !== "ok") {
    return (
      <SessionUnavailable
        message={
          session.status === "unavailable"
            ? session.message
            : "Sign in to open this auction."
        }
        requestId={session.status === "unavailable" ? session.requestId : null}
      />
    );
  }

  const permissions = session.permissions;
  if (!canAccessCatalogue(session.groupCodes, permissions)) {
    return <CatalogueUnauthorized />;
  }

  const canReview = canReviewCandidates(permissions);
  const canApprove = canApproveCandidates(permissions);
  if (!canReview && !canApprove) {
    return <CatalogueUnauthorized />;
  }

  // Started early so it loads alongside the case; awaited only on success.
  const queueNavPending =
    query.returnTo && typeof query.returnTo === "string"
      ? catalogueWorkflowNavigation("auctions", reviewCaseId, returnTo)
      : Promise.resolve(null);
  queueNavPending.catch(() => undefined);

  const [result, referenceResult] = await Promise.all([
    loadResult(
      () => loadApprovalCaseView(reviewCaseId, canApprove, listTab),
      "Unable to load this auction.",
    ),
    loadResult(
      () => getOperationsReferenceData(),
      "Unable to load reference data.",
    ),
  ]);

  if (!result.ok) return failedPage(result, { notFoundOn404: true });

  if (!referenceResult.ok) return failedPage(referenceResult);

  const { detail, workspace } = result.data;
  const statusLabel =
    detail.reviewCase.status === "APPROVED"
      ? "Approved"
      : detail.reviewCase.awaitingPublish
        ? "Approved · awaiting publish"
        : detail.reviewCase.status === "REJECTED"
          ? "Rejected"
          : detail.approval?.approvalInProgress
            ? "Awaiting approval"
            : "Pending review";

  const queueNav = await queueNavPending;

  if (workspace)
    return (
      <PairedApprovalWizard
        key={reviewCaseId}
        workspace={workspace}
        permissions={permissions}
        groups={session.groups}
        referenceData={referenceResult.data}
        returnTo={returnTo}
        listTab={listTab}
        queueNav={queueNav}
      />
    );

  return (
    <AuctionCaseDetailView
      detail={detail}
      permissions={permissions}
      groups={session.groups}
      referenceData={referenceResult.data}
      statusLabel={statusLabel}
      listTab={listTab}
      returnTo={returnTo}
      queueNav={queueNav}
    />
  );
}
