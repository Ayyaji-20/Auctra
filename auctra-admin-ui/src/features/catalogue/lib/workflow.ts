import type {
  WorkflowBucket,
  WorkflowItem,
  WorkflowQuery,
  WorkflowPage,
  WorkflowSection,
} from "@/lib/api/resources/catalogue-workflow";
import type {
  PropertyCatalogueParams,
  AuctionCatalogueParams,
} from "@/features/catalogue/lib/params";
import type { PropertyTableRow, AuctionTableRow } from "@/features/catalogue/lib/rows";
import { withReturnTo } from "@/lib/navigation/return-to";
import {
  formatCatalogueDate,
  formatRelativeAuction,
} from "@/features/catalogue/lib/format";
export const WORKFLOW_TABS = [
  { key: "all", label: "All" },
  { key: "awaiting", label: "Awaiting approval" },
  { key: "not-published", label: "Approved, not published" },
  { key: "published", label: "Published" },
  { key: "removed", label: "Unpublished" },
  { key: "archived", label: "Archived" },
  { key: "rejected", label: "Rejected" },
] as const;
export function workflowDesk(
  tab: PropertyCatalogueParams["tab"],
): WorkflowBucket | "all" {
  return tab === "not-published"
    ? "ready"
    : tab === "removed"
      ? "unpublished"
      : tab;
}
export function workflowQuery(
  params: PropertyCatalogueParams | AuctionCatalogueParams,
): WorkflowQuery {
  return {
    desk: workflowDesk(params.tab),
    q: params.q || undefined,
    city: params.city || undefined,
    bankName: params.bankName || undefined,
    sort: params.sort,
    cursor: params.cursor || undefined,
    ...("propertyType" in params
      ? { propertyType: params.propertyType || undefined }
      : {
          platform: params.platform || undefined,
          status: params.status || undefined,
          auctionDateFrom: params.auctionDateFrom || undefined,
          auctionDateTo: params.auctionDateTo || undefined,
        }),
  };
}
export function workflowPageOffset(
  page: Pick<WorkflowPage, "offset" | "limit">,
  params: Pick<PropertyCatalogueParams, "cursor" | "cursorTrail">,
): number | undefined {
  if (page.offset !== undefined) return page.offset;
  if (!params.cursor) return 0;
  // Older API instances return a page size without an offset.
  if (params.cursorTrail.length && page.limit !== undefined) {
    return params.cursorTrail.length * page.limit;
  }
  return undefined;
}

export function workflowHref(
  item: WorkflowItem,
  section: WorkflowSection,
  returnTo: string,
) {
  const path =
    item.source === "review" && item.reviewCaseId
      ? "/admin/" + section + "/case/" + item.reviewCaseId
      : item.publicId
        ? "/admin/" + section + "/" + item.publicId
        : item.propertyPublicId
          ? "/admin/properties/" + item.propertyPublicId
          : "/admin/" + section + "/case/" + item.reviewCaseId;
  return withReturnTo(path, returnTo);
}
export function workflowPropertyRow(
  item: WorkflowItem,
  returnTo: string,
): PropertyTableRow {
  return {
    key: item.id,
    href: workflowHref(item, "properties", returnTo),
    title: item.title,
    subtitle: [
      item.reference,
      [item.city, item.state].filter(Boolean).join(", "),
    ]
      .filter(Boolean)
      .join(" · "),
    propertyType: item.propertyType ?? "—",
    bankName: item.bankName,
    auctionsLabel:
      item.linkedAuctionCount +
      " auction" +
      (item.linkedAuctionCount === 1 ? "" : "s"),
    auctionsDate: item.startsAt ? formatCatalogueDate(item.startsAt) : null,
    auctionsRelative: formatRelativeAuction(item.startsAt),
    approvalCompleted: item.approvalCompleted,
    approvalTotal: item.approvalTotal,
    approvalSteps: item.approvalSteps,
    websiteState: item.websiteState,
    websiteVisibility: item.websiteVisibility,
    publishingStatus:
      item.websiteState === "PUBLISHED"
        ? "PUBLISHED"
        : item.bucket === "ready"
          ? "READY"
          : item.bucket === "archived"
            ? "ARCHIVED"
            : item.bucket === "unpublished"
              ? "UNPUBLISHED"
              : undefined,
    updateReady: item.updateReady,
    isUpdate:
      (item.source === "review" && !!item.propertyId) || item.updateReady,
    updatedAt: item.updatedAt,
  };
}
export function workflowAuctionRow(
  item: WorkflowItem,
  returnTo: string,
): AuctionTableRow {
  return {
    key: item.id,
    href: workflowHref(item, "auctions", returnTo),
    reference: item.reference,
    websiteVisibility: item.websiteVisibility,
    propertyTitle: item.title,
    propertyHint: [
      item.propertyReference,
      [item.city, item.state].filter(Boolean).join(", "),
    ]
      .filter(Boolean)
      .join(" · "),
    bankName: item.bankName,
    startsAt: item.startsAt,
    reserveAmount: item.reserveAmount,
    currency: item.currency,
    approvalCompleted: item.approvalCompleted,
    approvalTotal: item.approvalTotal,
    approvalSteps: item.approvalSteps,
    isUpdate:
      (item.source === "review" && !!item.propertyId) || item.updateReady,
  };
}
