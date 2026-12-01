import type { Metadata } from "next";
import Link from "next/link";
import { DashboardGreeting } from "@/features/dashboard/components/DashboardGreeting";
import { MobileQueueCards } from "@/features/dashboard/components/MobileQueueCards";
import { QueueBySource } from "@/features/dashboard/components/QueueBySource";
import { ReviewFirstTable } from "@/features/dashboard/components/ReviewFirstTable";
import { SummaryCards } from "@/features/dashboard/components/SummaryCards";
import { dashboardAccess } from "@/features/dashboard/lib/access";
import { dashboardCards } from "@/features/dashboard/lib/view";
import { loadDashboard } from "@/features/dashboard/load-dashboard";
import { PropertiesTable } from "@/features/properties/components/PropertiesTable";
import { EmptyState } from "@/components/shared/EmptyState";
import { ErrorState } from "@/components/shared/ErrorState";
import { SessionUnavailable } from "@/components/shared/SessionUnavailable";
import { getSessionAccess } from "@/lib/api/server-session";

export const metadata: Metadata = {
  title: "Dashboard",
};

// Load each dashboard widget using the operator permissions.
export default async function AdminDashboardPage() {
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

  const access = dashboardAccess(session.permissions, session.groupCodes);
  const { canReview, canApprove, hasCatalogue, canPublish, approvalHref } =
    access;

  if (!access.hasAnyWidget) {
    return (
      <div className="py-6">
        <DashboardGreeting />
        <div className="mt-4">
          <EmptyState
            title="No dashboard widgets"
            description="Ask an admin to assign review, catalogue, publishing, or lead permissions."
          />
        </div>
      </div>
    );
  }

  const { counts, queueItems, queueError, sourceCountRows, readyList, readyRows } =
    await loadDashboard(access);
  const { summaryCards, catalogueCards, catalogueQueueCards, queueCards } =
    dashboardCards(access, counts);

  return (
    <div className="py-6">
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <DashboardGreeting />
      </div>

      {queueCards.length > 0 && <MobileQueueCards cards={queueCards} />}

      {summaryCards.length > 0 ? (
        <div className="mt-4 hidden md:block">
          <SummaryCards cards={summaryCards} />
        </div>
      ) : null}

      {hasCatalogue && canReview ? (
        <section className="mt-8">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-foreground">
              Catalogue
            </h3>
          </div>
          <MobileQueueCards cards={catalogueQueueCards} />
          <div className="hidden md:block">
            <SummaryCards cards={catalogueCards} />
          </div>
        </section>
      ) : null}

      {canReview || canApprove ? (
        <section
          className={
            canReview && sourceCountRows.length > 0
              ? "mt-8 grid gap-4 xl:grid-cols-[minmax(0,1fr)_280px]"
              : "mt-8"
          }
        >
          <div>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-foreground">
                {canReview
                  ? "Review first — auction date soon"
                  : "Awaiting approval"}
              </h3>
              <Link
                href={canReview ? "/admin/review" : approvalHref}
                className="text-sm font-medium text-primary hover:underline"
              >
                Open queue
              </Link>
            </div>
            {queueItems.length === 0 && queueError ? (
              <ErrorState
                message={queueError.message}
                requestId={queueError.requestId}
              />
            ) : queueItems.length === 0 ? (
              <EmptyState
                title={
                  canReview
                    ? "Nothing in the review queue"
                    : "Nothing waiting for your approval"
                }
                description={
                  canReview
                    ? "New cases appear here as sources ingest listings."
                    : "Cases appear here after a steward sends them for approval."
                }
              />
            ) : (
              <ReviewFirstTable
                items={queueItems}
                detailRoute={canReview ? "review" : "property-case"}
              />
            )}
          </div>
          {canReview && sourceCountRows.length > 0 ? (
            <QueueBySource rows={sourceCountRows} />
          ) : null}
        </section>
      ) : null}

      {canPublish ? (
        <section className="mt-8">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-foreground">
              Ready to publish
            </h3>
            <Link
              href="/admin/properties?desk=ready"
              className="text-sm font-medium text-primary hover:underline"
            >
              Open properties
            </Link>
          </div>
          {!readyList || !readyList.ok ? (
            <ErrorState
              message={readyList?.message ?? "Unable to load properties."}
              requestId={readyList?.requestId ?? null}
            />
          ) : readyRows.length === 0 ? (
            <EmptyState
              title="Nothing ready to publish"
              description="Draft properties appear here after every approval step is complete."
            />
          ) : (
            <PropertiesTable items={readyRows} />
          )}
        </section>
      ) : null}
    </div>
  );
}
