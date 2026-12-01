import type { Metadata } from "next";
import { ReviewChangesSummary } from "@/features/review/components/ReviewChangesSummary";
import { redirect } from "next/navigation";
import { MediaUploadButton } from "@/features/review/components/MediaUploadButton";
import { ImageViewer } from "@/features/review/components/ImageViewer";
import {
  approvalFeedbackItems,
  ReviewApprovalPanel,
} from "@/features/review/components/ReviewApprovalPanel";
import { ReviewDocuments } from "@/features/review/components/ReviewDocuments";
import { ReviewConflicts } from "@/features/review/components/ReviewConflicts";
import { ReviewIssues } from "@/features/review/components/ReviewIssues";
import { ReviewMatches } from "@/features/review/components/ReviewMatches";
import { ReviewRecordHeader } from "@/features/review/components/ReviewRecordHeader";
import {
  ReviewDraftFooter,
  ReviewDraftProvider,
  ReviewRecordFields,
} from "@/features/review/components/ReviewRecordForm";
import { ReviewSource } from "@/features/review/components/ReviewSource";
import { EmptyState } from "@/components/shared/EmptyState";
import { failedPage } from "@/components/shared/failed-page";
import { SessionUnavailable } from "@/components/shared/SessionUnavailable";
import { loadResult } from "@/lib/api/load-result";
import { getOperationsReferenceData } from "@/lib/api/resources/reference-data";
import {
  getReviewCase,
  getReviewCaseNavigation,
} from "@/lib/api/resources/review-cases";
import { getSessionAccess } from "@/lib/api/server-session";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import type { AccessGroup } from "@/lib/api/types/session";
import {
  canAccessCatalogue,
  canApproveCandidates,
  canReviewCandidates,
} from "@/lib/auth/permissions";
import { primaryContribution } from "@/features/review/lib/draft";
import { resolveReturnTo, withReturnTo } from "@/lib/navigation/return-to";
import {
  parseWorkspaceFrom,
  workspaceExitHref,
  type ReviewWorkspaceFrom,
} from "@/features/review/lib/approval-workspace";
import {
  queueParamsFromReturnTo,
  toListQuery,
} from "@/features/review/lib/queue-params";
import type { RecordNavigation } from "@/lib/navigation/record-navigation";
import { RecordScreenLayout } from "@/components/layout/RecordScreenLayout";

export const metadata: Metadata = {
  title: "Review record",
};

type ReviewDetailPageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string; tab?: string; returnTo?: string }>;
};

/** Renders a loaded review case detail from GET /reviewCases/:id. */
function ReviewDetailView({
  detail,
  permissions,
  groups,
  referenceData,
  queueNav,
  workspaceFrom,
  workspaceTab,
  returnTo,
}: {
  detail: ReviewCaseDetail;
  permissions: string[];
  groups: AccessGroup[];
  referenceData: Awaited<ReturnType<typeof getOperationsReferenceData>>;
  queueNav: RecordNavigation | null;
  workspaceFrom: ReviewWorkspaceFrom;
  workspaceTab?: string;
  returnTo: string;
}) {
  const images = detail.images ?? [];
  const documents = detail.documents ?? [];
  const returned = approvalFeedbackItems(detail.approval).some(
    (feedback) =>
      feedback.kind === "REQUEST_CHANGES" &&
      feedback.cycle === detail.approval?.cycle,
  );

  return (
    <ReviewDraftProvider
      detail={detail}
      permissions={permissions}
      groups={groups}
      referenceData={referenceData}
      workspaceFrom={workspaceFrom}
      workspaceTab={workspaceTab}
      returnTo={returnTo}
      nextHref={queueNav?.nextHref ?? null}
    >
      <RecordScreenLayout
        header={
          <ReviewRecordHeader
            detail={detail}
            queueNav={queueNav}
            workspaceFrom={workspaceFrom}
            workspaceTab={workspaceTab}
            backHref={returnTo}
          />
        }
        footer={<ReviewDraftFooter />}
        bodyClassName="px-4 py-5 md:px-6"
      >
        <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
          <div className="flex min-w-0 flex-col gap-4">
            <ReviewChangesSummary detail={detail} />
            <ReviewConflicts
              conflicts={detail.conflicts ?? []}
              contributions={detail.contributions ?? []}
              detail={detail}
            />
            <ReviewIssues errors={detail.validationErrors ?? []} />
            <ReviewMatches
              matches={detail.possibleMatches ?? []}
              detail={detail}
              returnTo={returnTo}
            />
            <ReviewRecordFields />
          </div>
          <aside
            className={
              returned
                ? "contents xl:flex xl:min-w-0 xl:flex-col xl:gap-4"
                : "flex min-w-0 flex-col gap-4"
            }
          >
            <div className={returned ? "order-first xl:order-none" : undefined}>
              <ReviewApprovalPanel detail={detail} />
            </div>
            <section className="min-w-0 rounded-xl border border-ink-200 bg-white p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink-800">
                  Images {images.length}
                </h3>
                <MediaUploadButton
                  assetKind="PHOTO"
                  accept="image/jpeg,image/png,image/webp"
                />
              </div>
              <ImageViewer images={images} />
            </section>
            <ReviewDocuments documents={documents} />
            <ReviewSource detail={detail} />
          </aside>
        </div>
      </RecordScreenLayout>
    </ReviewDraftProvider>
  );
}

/** Review workspace with submit / approve / reject wired to the API. */
export default async function ReviewDetailPage({
  params,
  searchParams,
}: ReviewDetailPageProps) {
  const { id } = await params;
  const query = await searchParams;
  const workspaceFrom = parseWorkspaceFrom(query.from);
  const workspaceTab = query.tab?.trim() || undefined;
  const returnTo = resolveReturnTo(
    query.returnTo,
    workspaceExitHref(workspaceFrom, workspaceTab),
  );
  if (workspaceFrom === "properties" || workspaceFrom === "auctions") {
    const caseBase =
      workspaceFrom === "properties"
        ? `/admin/properties/case/${id}`
        : `/admin/auctions/case/${id}`;
    const caseHref = `${caseBase}${workspaceTab === "rejected" ? "?tab=rejected" : ""}`;
    redirect(withReturnTo(caseHref, returnTo));
  }
  const session = await getSessionAccess();
  if (session.status !== "ok") {
    return (
      <SessionUnavailable
        message={
          session.status === "unavailable"
            ? session.message
            : "Sign in to open this case."
        }
        requestId={session.status === "unavailable" ? session.requestId : null}
      />
    );
  }

  const permissions = session.permissions;
  const canReview = canReviewCandidates(permissions);
  const canApprove = canApproveCandidates(permissions);

  if (!canReview && !canApprove) {
    return (
      <div className="py-6">
        <EmptyState
          title="No review access"
          description="Ask an admin to assign you to a review or approval group."
        />
      </div>
    );
  }

  const approvalList = canReview
    ? {
        primaryCandidateStatus: "DRAFT" as const,
        hasRequestedChanges: false,
      }
    : { inbox: "approval" as const };

  const queueParams = queueParamsFromReturnTo(returnTo);
  const queueQuery = queueParams
    ? toListQuery(queueParams)
    : { ...approvalList, limit: "10" };

  // Prev/next comes from the search index; when search is down the list is down too,
  // so there is no second source to fall back to and the buttons are just hidden.
  const [result, referenceResult, navResult] = await Promise.all([
    loadResult(() => getReviewCase(id), "Unable to load this case."),
    loadResult(
      () => getOperationsReferenceData(),
      "Unable to load reference data.",
    ),
    loadResult(
      () => getReviewCaseNavigation(id, queueQuery),
      "Unable to load review navigation.",
    ),
  ]);

  if (!result.ok) return failedPage(result, { notFoundOn404: true });

  if (!referenceResult.ok) return failedPage(referenceResult);

  const primary = primaryContribution(result.data.contributions);
  const pendingApproval = primary?.status === "PENDING_APPROVAL";

  const hasCatalogue = canAccessCatalogue(session.groupCodes, permissions);
  // Cases in approval are decided in the paired workspace on the case page. Catalogue
  // users opening from the review queue keep this read-only view; approvers without
  // catalogue access have no other way in, so they always go to the case page.
  if (
    pendingApproval &&
    ((workspaceFrom !== "review" && hasCatalogue) || (canApprove && !hasCatalogue))
  ) {
    redirect(withReturnTo(`/admin/properties/case/${id}`, returnTo));
  }

  let queueNav: RecordNavigation | null = null;
  if (navResult?.ok && navResult.data.current !== null) {
    queueNav = {
      current: navResult.data.current,
      total: navResult.data.total,
      previousHref: navResult.data.previous
        ? withReturnTo(
            `/admin/review/${navResult.data.previous.reviewCaseId}`,
            returnTo,
          )
        : null,
      nextHref: navResult.data.next
        ? withReturnTo(
            `/admin/review/${navResult.data.next.reviewCaseId}`,
            returnTo,
          )
        : null,
    };
  }

  return (
    <ReviewDetailView
      detail={result.data}
      permissions={permissions}
      groups={session.groups}
      referenceData={referenceResult.data}
      queueNav={queueNav}
      workspaceFrom={workspaceFrom}
      workspaceTab={workspaceTab}
      returnTo={returnTo}
    />
  );
}
