import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { MissingFromSourceTable } from "@/features/review/components/MissingFromSourceTable";
import { ReviewQueueMobileControls } from "@/features/review/components/ReviewQueueMobileControls";
import { ReviewQueuePagination } from "@/features/review/components/ReviewQueuePagination";
import { totalLabelOf } from "@/lib/ui/total-label";
import { ReviewQueueTable } from "@/features/review/components/ReviewQueueTable";
import { ReviewQueueTabs } from "@/features/review/components/ReviewQueueTabs";
import { ReviewQueueToolbar } from "@/features/review/components/ReviewQueueToolbar";
import { EmptyState } from "@/components/shared/EmptyState";
import { ErrorState } from "@/components/shared/ErrorState";
import { SessionUnavailable } from "@/components/shared/SessionUnavailable";
import { loadResult } from "@/lib/api/load-result";
import { listReviewCases } from "@/lib/api/resources/review-cases";
import { listSourceListings } from "@/lib/api/resources/source-listings";
import { listReadableSources, listSources } from "@/lib/api/resources/sources";
import { getSessionAccess } from "@/lib/api/server-session";
import {
  canAccessCatalogue,
  canApproveCandidates,
  canManageSources,
  canReviewCandidates,
} from "@/lib/auth/permissions";
import {
  needsCorrectionQuery,
  stewardRejectedQuery,
  toReviewQuery,
  myDraftsQuery,
  submittedForApprovalQuery,
} from "@/features/review/lib/queue-queries";
import {
  parseQueueParams,
  queueFilterQuery,
  toQueueSearch,
  toListQuery,
  type ReviewQueueParams,
} from "@/features/review/lib/queue-params";

export const metadata: Metadata = {
  title: "Review queue",
};

type ReviewPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Approvers without review: approval lives on Properties when catalogue is available. */
function queueForRole(
  params: ReviewQueueParams,
  canReview: boolean,
  canApprove: boolean,
): ReviewQueueParams {
  if (canReview || !canApprove) {
    return { ...params, inbox: "" };
  }
  return { ...params, inbox: "approval", view: "", status: "OPEN" };
}

/** Review queue: steward desk + missing-from-source listings. */
export default async function ReviewPage({ searchParams }: ReviewPageProps) {
  const session = await getSessionAccess();
  if (session.status !== "ok") {
    return (
      <SessionUnavailable
        message={
          session.status === "unavailable"
            ? session.message
            : "Sign in to load your queue."
        }
        requestId={session.status === "unavailable" ? session.requestId : null}
      />
    );
  }

  const permissions = session.permissions;
  const canReview = canReviewCandidates(permissions);
  const canApprove = canApproveCandidates(permissions);
  const hasCatalogue = canAccessCatalogue(session.groupCodes, permissions);
  const rawParams = parseQueueParams(await searchParams);

  if (!canReview && canApprove && hasCatalogue) {
    redirect("/admin/properties?tab=awaiting");
  }
  if (canReview && hasCatalogue && rawParams.inbox === "approval") {
    redirect("/admin/properties?tab=awaiting");
  }

  const params = queueForRole(rawParams, canReview, canApprove);
  const isMissingFromSource = params.view === "missing-from-source";

  if (!canReview && !canApprove) {
    return (
      <div className="py-6">
        <EmptyState
          title="No review or approval queue"
          description="Ask an admin to assign you to a review or approval group."
        />
      </div>
    );
  }

  if (isMissingFromSource && !canReview) {
    redirect("/admin/review");
  }

  const countFilters = queueFilterQuery(params);

  const [
    sourcesResult,
    result,
    staleResult,
    facetResult,
    openResult,
    correctionResult,
    draftsResult,
    rejectedResult,
    approvedResult,
    staleCountResult,
  ] = await Promise.all([
    canManageSources(permissions)
      ? loadResult(listSources, "Unable to load sources.")
      : canReview
        ? loadResult(listReadableSources, "Unable to load sources.")
        : Promise.resolve(null),
    isMissingFromSource
      ? Promise.resolve(null)
      : loadResult(
          () => listReviewCases(toListQuery(params)),
          "Unable to load the review queue.",
        ),
    isMissingFromSource
      ? loadResult(
          () =>
            listSourceListings({
              status: "STALE_CANDIDATE",
              city: params.city || undefined,
              sourceId: params.sourceId || undefined,
              cursor: params.cursor || undefined,
            }),
          "Unable to load listings missing from source.",
        )
      : Promise.resolve(null),
    canReview
      ? loadResult(
          () =>
            listReviewCases({
              includeFacets: true,
              limit: "0",
              status: "OPEN",
              hasWarnings: false,
              hasBlockingIssues: false,
              hasPossibleDuplicate: false,
              q: params.q || undefined,
              city: params.city || undefined,
              bankName: params.bankName || undefined,
            }),
          "Unable to load filter options.",
        )
      : Promise.resolve(null),
    canReview
      ? loadResult(
          () => listReviewCases({ ...toReviewQuery(), ...countFilters, limit: "0" }),
          "Unable to load review counts.",
        )
      : Promise.resolve(null),
    canReview
      ? loadResult(
          () => listReviewCases({ ...needsCorrectionQuery(), ...countFilters, limit: "0" }),
          "Unable to load review counts.",
        )
      : Promise.resolve(null),
    canReview
      ? loadResult(
          () => listReviewCases({ ...myDraftsQuery(), ...countFilters, limit: "0" }),
          "Unable to load review counts.",
        )
      : Promise.resolve(null),
    canReview
      ? loadResult(
          () => listReviewCases({ ...stewardRejectedQuery(), ...countFilters, limit: "0" }),
          "Unable to load review counts.",
        )
      : Promise.resolve(null),
    canReview
      ? loadResult(
          () => listReviewCases({ ...submittedForApprovalQuery(), ...countFilters, limit: "0" }),
          "Unable to load review counts.",
        )
      : Promise.resolve(null),

    canReview
      ? loadResult(
          () => listSourceListings({ 
            status: "STALE_CANDIDATE", 
            city: params.city || undefined,
            sourceId: params.sourceId || undefined,
            limit: "0" 
          }),
          "Unable to load listing counts.",
        )
      : Promise.resolve(null),
  ]);

  const items = result?.ok ? result.data.items : [];
  const staleItems = staleResult?.ok ? staleResult.data.items : [];
  const sources = sourcesResult?.ok ? sourcesResult.data : [];
  const facets = facetResult?.ok ? facetResult.data.facets : undefined;

  return (
    <div className="py-2 md:py-3">
      <ReviewQueueTabs
        params={params}
        showReview={canReview}
        counts={{
          open: totalLabelOf(openResult),
          correction: totalLabelOf(correctionResult),
          drafts: totalLabelOf(draftsResult),
          rejected: totalLabelOf(rejectedResult),
          approved: totalLabelOf(approvedResult),
          missingFromSource: totalLabelOf(staleCountResult),
        }}
      />
      {isMissingFromSource ? (
        <p className="mb-4 text-sm text-muted-foreground">
          Listings not seen in the latest full inventory crawl — they may have
          been removed from the source site. Open the property to review or
          archive.
        </p>
      ) : (
        <>
          <div className="mb-4 hidden md:block">
            <ReviewQueueToolbar
              params={params}
              sources={sources}
              cities={facets?.cities ?? []}
              banks={facets?.banks ?? []}
            />
          </div>
          <ReviewQueueMobileControls
            params={params}
            sources={sources}
            cities={facets?.cities ?? []}
            banks={facets?.banks ?? []}
            total={result?.ok ? (result.data.total ?? 0) : 0}
            totalCapped={result?.ok ? result.data.totalCapped : false}
          />
        </>
      )}
      {isMissingFromSource ? (
        !staleResult || !staleResult.ok ? (
          <ErrorState
            message={staleResult?.message ?? "Unable to load listings."}
            requestId={staleResult?.requestId ?? null}
          />
        ) : (
          <>
            <MissingFromSourceTable
              items={staleItems}
              returnTo={toQueueSearch(params)}
            />
            {staleItems.length > 0 ? (
              <ReviewQueuePagination
                params={params}
                nextCursor={staleResult.data.nextCursor}
                pageSize={staleResult.data.limit ?? 20}
                total={staleResult.data.total}
                totalCapped={staleResult.data.totalCapped}
              />
            ) : null}
          </>
        )
      ) : result?.ok ? (
        items.length === 0 ? (
          <EmptyState
            title={
              params.view === "needs-correction"
                ? "No cases need correction"
                : params.view === "my-drafts"
                  ? "No saved drafts"
                  : params.status === "REJECTED"
                    ? "No steward-rejected cases"
                    : params.status === "APPROVED"
                      ? "Nothing submitted for approval"
                      : "No cases in this view"
            }
            description={
              params.view === "needs-correction"
                ? "Cases sent back from approval with request changes appear here."
                : params.view === "my-drafts"
                  ? "Cases you saved with “Save for later” appear here while still in draft. After send for approval they move to Submitted for approval and Properties."
                  : params.status === "REJECTED"
                    ? "Rejects during approval appear under Properties → Rejected."
                    : params.status === "APPROVED"
                      ? "Cases you sent for approval appear here once the candidate moves to pending approval."
                      : hasCatalogue
                        ? "After you send for approval, cases move to Properties → Awaiting approval."
                        : "Try another tab, filter, or search term."
            }
          />
        ) : (
          <>
            <ReviewQueueTable items={items} returnTo={toQueueSearch(params)} />
            <ReviewQueuePagination
              params={params}
              nextCursor={result.data.nextCursor}
              pageSize={result.data.limit ?? 20}
              total={result.data.total}
              totalCapped={result.data.totalCapped}
            />
          </>
        )
      ) : (
        <ErrorState
          message={result?.message ?? "Unable to load the review queue."}
          requestId={result?.requestId ?? null}
        />
      )}
    </div>
  );
}
