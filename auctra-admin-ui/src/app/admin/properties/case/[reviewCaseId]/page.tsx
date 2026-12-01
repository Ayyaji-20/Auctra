import type { Metadata } from "next";
import { PropertyCaseDetailView } from "@/features/properties/components/PropertyCaseDetailView";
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
  title: "Property",
};

type PropertyCasePageProps = {
  params: Promise<{ reviewCaseId: string }>;
  searchParams: Promise<{ tab?: string; returnTo?: string }>;
};

/** Pending catalogue case opened from Properties — stays in catalogue chrome. */
export default async function PropertyCasePage({
  params,
  searchParams,
}: PropertyCasePageProps) {
  const { reviewCaseId } = await params;
  const query = await searchParams;
  const listTab = query.tab === "rejected" ? "rejected" : undefined;
  const returnTo = resolveReturnTo(
    query.returnTo,
    workspaceExitHref("properties", listTab),
  );
  const session = await getSessionAccess();
  if (session.status !== "ok") {
    return (
      <SessionUnavailable
        message={
          session.status === "unavailable"
            ? session.message
            : "Sign in to open this property."
        }
        requestId={session.status === "unavailable" ? session.requestId : null}
      />
    );
  }

  const permissions = session.permissions;
  const canReview = canReviewCandidates(permissions);
  const canApprove = canApproveCandidates(permissions);
  // Approvers decide here even without catalogue access (the review page sends them here).
  if (
    (!canAccessCatalogue(session.groupCodes, permissions) && !canApprove) ||
    (!canReview && !canApprove)
  ) {
    return <CatalogueUnauthorized />;
  }

  // Started early so it loads alongside the case; awaited only on success.
  const queueNavPending =
    query.returnTo && typeof query.returnTo === "string"
      ? catalogueWorkflowNavigation("properties", reviewCaseId, returnTo)
      : Promise.resolve(null);
  queueNavPending.catch(() => undefined);

  const [result, referenceResult] = await Promise.all([
    loadResult(
      () => loadApprovalCaseView(reviewCaseId, canApprove, listTab),
      "Unable to load this property.",
    ),
    loadResult(
      () => getOperationsReferenceData(),
      "Unable to load reference data.",
    ),
  ]);

  if (!result.ok) return failedPage(result, { notFoundOn404: true });

  if (!referenceResult.ok) return failedPage(referenceResult);

  const { detail, workspace } = result.data;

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
    <PropertyCaseDetailView
      detail={detail}
      permissions={permissions}
      groups={session.groups}
      referenceData={referenceResult.data}
      listTab={listTab}
      returnTo={returnTo}
      queueNav={queueNav}
    />
  );
}
