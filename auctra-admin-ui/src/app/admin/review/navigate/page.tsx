import { redirect } from "next/navigation";
import { ErrorState } from "@/components/shared/ErrorState";
import { SessionUnavailable } from "@/components/shared/SessionUnavailable";
import { loadResult } from "@/lib/api/load-result";
import { listReviewCases } from "@/lib/api/resources/review-cases";
import { getSessionAccess } from "@/lib/api/server-session";
import {
  canApproveCandidates,
  canReviewCandidates,
} from "@/lib/auth/permissions";
import {
  resolveReturnTo,
  withReturnTo,
} from "@/lib/navigation/return-to";
import {
  queueParamsFromReturnTo,
  toListQuery,
} from "@/features/review/lib/queue-params";

type Props = {
  searchParams: Promise<{
    direction?: string;
    returnTo?: string;
  }>;
};

export default async function ReviewNavigationPage({
  searchParams,
}: Props) {
  const query = await searchParams;

  // Use the same authentication checks as the review detail page.
  const session = await getSessionAccess();

  if (session.status !== "ok") {
    return (
      <SessionUnavailable
        message={
          session.status === "unavailable"
            ? session.message
            : "Sign in to open this queue."
        }
        requestId={
          session.status === "unavailable"
            ? session.requestId
            : null
        }
      />
    );
  }

  const canReview = canReviewCandidates(session.permissions);
  const canApprove = canApproveCandidates(session.permissions);

  if (!canReview && !canApprove) {
    redirect("/admin");
  }

  if (
    query.direction !== "next" &&
    query.direction !== "previous"
  ) {
    redirect("/admin/review");
  }

  const returnTo = resolveReturnTo(
    query.returnTo,
    "/admin/review",
  );

  const params = queueParamsFromReturnTo(returnTo);

  if (!params || params.view === "missing-from-source") {
    redirect("/admin/review");
  }

  const result = await loadResult(
    () => listReviewCases(toListQuery(params)),
    "Unable to load the next review batch.",
  );

  if (!result.ok) {
    return (
      <div className="space-y-4 p-6">
        <ErrorState
          message={result.message}
          requestId={result.requestId}
        />
        <a href={returnTo} className="underline">
          Return to review queue
        </a>
      </div>
    );
  }

  const items = result.data.items;

  const item =
    query.direction === "previous"
      ? items[items.length - 1]
      : items[0];

  if (!item) {
    redirect(returnTo);
  }

  redirect(
    withReturnTo(
      `/admin/review/${item.reviewCaseId}`,
      returnTo,
    ),
  );
}