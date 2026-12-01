import "server-only";
import { loadResult } from "@/lib/api/load-result";
import {
  getWorkflowSummary,
  listCatalogueWorkflow,
} from "@/lib/api/resources/catalogue-workflow";
import { listReviewCases } from "@/lib/api/resources/review-cases";
import { listLeads } from "@/lib/api/resources/leads";
import { listSourceListings } from "@/lib/api/resources/source-listings";
import {
  needsCorrectionQuery,
  pendingApprovalQuery,
  toReviewQuery,
  withoutAwaitingPublish,
} from "@/features/review/lib/queue-queries";
import { workflowPropertyRow } from "@/features/catalogue/lib/workflow";
import type { DashboardAccess } from "@/features/dashboard/lib/access";
import type { DashboardCounts } from "@/features/dashboard/lib/view";

/** Loads only the widgets this operator can see; each one fails on its own. */
export async function loadDashboard(access: DashboardAccess) {
  const { canReview, canApprove, hasCatalogue, canPublish } = access;
  const [
    toReviewResult,
    correctionResult,
    awaitingResult,
    queueResult,
    queueFallbackResult,
    interventionResult,
    leadsResult,
    propertySummary,
    auctionSummary,
    readyList,
  ] = await Promise.all([
    canReview
      ? loadResult(
          () =>
            listReviewCases({
              ...toReviewQuery(),
              includeFacets: true,
              limit: "1",
            }),
          "Unable to load review counts.",
        )
      : Promise.resolve(null),
    canReview
      ? loadResult(
          () => listReviewCases({ ...needsCorrectionQuery(), limit: "1" }),
          "Unable to load review counts.",
        )
      : Promise.resolve(null),
    access.showApproval && !hasCatalogue
      ? loadResult(
          () =>
            listReviewCases({
              ...pendingApprovalQuery(canReview, {}),
              limit: "0",
            }),
          "Unable to load approval counts.",
        )
      : Promise.resolve(null),
    canReview
      ? loadResult(
          () =>
            listReviewCases({
              ...toReviewQuery(),
              sort: "auctionStartsAt",
              limit: "25",
            }),
          "Unable to load the review queue.",
        )
      : canApprove
        ? loadResult(
            () =>
              listReviewCases({
                ...pendingApprovalQuery(false, {}),
                sort: "auctionStartsAt",
                limit: "25",
              }),
            "Unable to load cases for approval.",
          )
        : Promise.resolve(null),
    canReview
      ? loadResult(
          () => listReviewCases({ ...toReviewQuery(), limit: "5" }),
          "Unable to load the review queue.",
        )
      : canApprove
        ? loadResult(
            () =>
              listReviewCases({
                ...pendingApprovalQuery(false, {}),
                limit: "5",
              }),
            "Unable to load cases for approval.",
          )
        : Promise.resolve(null),
    access.showIntervention
      ? loadResult(
          () => listSourceListings({ status: "STALE_CANDIDATE", limit: "1" }),
          "Unable to load source listings.",
        )
      : Promise.resolve(null),
    access.showLeads
      ? loadResult(listLeads, "Unable to load leads.")
      : Promise.resolve(null),
    hasCatalogue || canPublish
      ? loadResult(
          () => getWorkflowSummary("properties"),
          "Unable to load property counts.",
        )
      : Promise.resolve(null),
    access.showCatalogue
      ? loadResult(
          () => getWorkflowSummary("auctions"),
          "Unable to load auction counts.",
        )
      : Promise.resolve(null),
    canPublish
      ? loadResult(
          () =>
            listCatalogueWorkflow("properties", {
              desk: "ready",
              sort: "updatedAt",
              limit: "10",
            }),
          "Unable to load properties ready to publish.",
        )
      : Promise.resolve(null),
  ]);

  const propertyCounts = propertySummary?.ok
    ? propertySummary.data.counts
    : undefined;
  const counts: DashboardCounts = {
    toReview: toReviewResult?.ok ? (toReviewResult.data.total ?? 0) : 0,
    needsCorrection: correctionResult?.ok
      ? (correctionResult.data.total ?? 0)
      : 0,
    awaitingApproval:
      propertyCounts?.awaiting ??
      (awaitingResult?.ok ? (awaitingResult.data.total ?? 0) : 0),
    intervention: interventionResult?.ok
      ? (interventionResult.data.total ?? interventionResult.data.items.length)
      : 0,
    leads: leadsResult?.ok
      ? (leadsResult.data.total ?? leadsResult.data.items.length)
      : 0,
    properties: propertyCounts?.all ?? 0,
    auctions: auctionSummary?.ok ? auctionSummary.data.counts.all : 0,
    published: propertyCounts?.published ?? 0,
    ready: propertyCounts?.ready ?? 0,
    unpublished: propertyCounts?.unpublished ?? 0,
    archived: propertyCounts?.archived ?? 0,
  };

  const soonestAuctions = withoutAwaitingPublish(
    queueResult?.ok ? queueResult.data.items : [],
  ).slice(0, 5);
  const queueItems =
    soonestAuctions.length > 0
      ? soonestAuctions
      : withoutAwaitingPublish(
          queueFallbackResult?.ok ? queueFallbackResult.data.items : [],
        ).slice(0, 5);

  return {
    counts,
    queueItems,
    queueError: queueResult && !queueResult.ok ? queueResult : null,
    sourceCountRows: (toReviewResult?.ok
      ? (toReviewResult.data.facets?.sourceCounts ?? [])
      : []
    ).map((row) => ({ sourceCode: row.code, count: row.count })),
    readyList,
    readyRows: readyList?.ok
      ? readyList.data.items.map((item) =>
          workflowPropertyRow(item, "/admin/properties?tab=not-published"),
        )
      : [],
  };
}
