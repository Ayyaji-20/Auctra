import type { ReactNode } from "react";
import { getSessionProfile } from "@/lib/api/server-session";
import { loadResult } from "@/lib/api/load-result";
import {
  getWorkflowSummary,
  listCatalogueWorkflow,
  type WorkflowItem,
  type WorkflowSection,
} from "@/lib/api/resources/catalogue-workflow";
import {
  canAccessCatalogue,
  canPublishProperties,
  canApproveCandidates,
  canReviewCandidates,
} from "@/lib/auth/permissions";
import type {
  PropertyCatalogueParams,
  AuctionCatalogueParams,
} from "@/features/catalogue/lib/params";
import {
  workflowDesk,
  workflowQuery,
  workflowPageOffset,
  WORKFLOW_TABS,
} from "@/features/catalogue/lib/workflow";
import { auctionStatusLabel } from "@/features/catalogue/lib/format";
import { CatalogueTabs } from "@/features/catalogue/components/CatalogueTabs";
import { CataloguePagination } from "@/features/catalogue/components/CataloguePagination";
import { CatalogueUnauthorized } from "@/features/catalogue/components/CatalogueUnauthorized";
import { ErrorState } from "@/components/shared/ErrorState";
import { EmptyState } from "@/components/shared/EmptyState";

type Option = { code: string; label: string };

export type CatalogueFacetOptions = {
  cities: string[];
  banks: string[];
  propertyTypes: Option[];
  platforms: Option[];
  auctionStatuses: Option[];
};

export async function CatalogueWorkflowPage({
  section,
  params,
  hasFilters,
  noun,
  tabHref,
  prevHref,
  nextHref,
  toolbar,
  mobileControls,
  table,
}: {
  section: WorkflowSection;
  params: PropertyCatalogueParams | AuctionCatalogueParams;
  hasFilters: boolean;
  noun: { one: string; many: string };
  tabHref: (tab: string) => string;
  prevHref: string;
  nextHref: (cursor: string) => string;
  toolbar: (facets: CatalogueFacetOptions) => ReactNode;
  mobileControls: (facets: CatalogueFacetOptions, total: number) => ReactNode;
  table: (items: WorkflowItem[]) => ReactNode;
}) {
  const session = await getSessionProfile(),
    permissions = session?.permissions ?? [];
  const catalogue = canAccessCatalogue(session?.groupCodes ?? [], permissions);
  if (
    !catalogue &&
    !(section === "properties" && canPublishProperties(permissions))
  )
    return <CatalogueUnauthorized />;
  const [summary, result] = await Promise.all([
    loadResult(
      () => getWorkflowSummary(section),
      "Unable to load catalogue counts.",
    ),
    loadResult(
      () => listCatalogueWorkflow(section, workflowQuery(params)),
      "Unable to load records.",
    ),
  ]);
  const facets = summary.ok ? summary.data.facets : undefined;
  const options: CatalogueFacetOptions = {
    cities: facets?.cities ?? [],
    banks: facets?.banks ?? [],
    propertyTypes: (facets?.propertyTypes ?? []).map((code) => ({
      code,
      label: code,
    })),
    platforms: (facets?.platforms ?? []).map((code) => ({
      code,
      label: code,
    })),
    auctionStatuses: (facets?.statuses ?? []).map((code) => ({
      code,
      label: auctionStatusLabel(code),
    })),
  };
  const total = result.ok ? (result.data.total ?? 0) : 0;
  const canReview =
    canReviewCandidates(permissions) || canApproveCandidates(permissions);
  const tabs = WORKFLOW_TABS.filter(
    (tab) => canReview || !["awaiting", "rejected"].includes(tab.key),
  ).map((tab) => ({
    key: tab.key,
    label:
      tab.key === "all" && section === "properties"
        ? "All properties"
        : tab.label,
    href: tabHref(tab.key),
    count: summary.ok ? summary.data.counts[workflowDesk(tab.key)] : undefined,
  }));
  const offset = result.ok
    ? workflowPageOffset(result.data, params)
    : undefined;
  return (
    <div className="py-3">
      <CatalogueTabs activeKey={params.tab} tabs={tabs} />
      {hasFilters ? (
        <p className="mb-3 text-xs text-ink-500">
          Tab counts show all records. Filters apply to the table results.
        </p>
      ) : null}
      <div className="mb-4 hidden md:block">{toolbar(options)}</div>
      <div className="mb-4 md:hidden">{mobileControls(options, total)}</div>
      {!summary.ok ? (
        <ErrorState message={summary.message} requestId={summary.requestId} />
      ) : null}
      {!result.ok ? (
        <ErrorState message={result.message} requestId={result.requestId} />
      ) : (
        <>
          <p className="mb-3 text-sm text-ink-500">
            {total} {hasFilters ? "matching " : ""}
            {total === 1 ? noun.one : noun.many}
          </p>
          {!result.data.items.length ? (
            <EmptyState
              title="No matching records"
              description="Try another tab or clear the filters."
            />
          ) : (
            table(result.data.items)
          )}
          <CataloguePagination
            nextCursor={result.data.nextCursor}
            pageSize={result.data.limit ?? result.data.items.length}
            total={total}
            offset={offset}
            itemCount={result.data.items.length}
            hasPrev={!!params.cursor}
            prevHref={prevHref}
            hrefFor={nextHref}
          />
        </>
      )}
    </div>
  );
}
