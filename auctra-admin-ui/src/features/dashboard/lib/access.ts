import {
  canAccessCatalogue,
  canApproveCandidates,
  canPublishProperties,
  canReadLeads,
  canReviewCandidates,
  isPublishOnly,
} from "@/lib/auth/permissions";

/** Which dashboard widgets this operator sees. */
export function dashboardAccess(permissions: string[], groupCodes: string[]) {
  const canReview = canReviewCandidates(permissions);
  const canApprove = canApproveCandidates(permissions);
  const hasCatalogue = canAccessCatalogue(groupCodes, permissions);
  const canPublish = canPublishProperties(permissions);
  const showLeads = canReadLeads(permissions);
  return {
    canReview,
    canApprove,
    hasCatalogue,
    canPublish,
    showLeads,
    // Catalogue-wide totals are steward and approver context, not publisher work.
    showCatalogue: hasCatalogue && !isPublishOnly(permissions),
    // The intervention list API requires candidate:review.
    showIntervention: canReview,
    showApproval: canApprove || (canReview && hasCatalogue),
    approvalHref: hasCatalogue
      ? "/admin/properties?tab=awaiting"
      : "/admin/review?inbox=approval",
    hasAnyWidget:
      canReview || canApprove || hasCatalogue || canPublish || showLeads,
  };
}

export type DashboardAccess = ReturnType<typeof dashboardAccess>;
