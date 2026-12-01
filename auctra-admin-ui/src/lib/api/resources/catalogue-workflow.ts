import { cache } from "react";
import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import type {
  CatalogueListFacets,
  WebsiteState,
} from "@/lib/api/types/catalogue";
import type { Paginated } from "@/lib/api/types/common";
import type { AuctionStatus } from "@/lib/api/types/review";
export type WebsiteVisibility = "VISIBLE" | "HIDDEN";
export type WorkflowSection = "properties" | "auctions";
export type WorkflowBucket =
  "awaiting" | "ready" | "published" | "unpublished" | "archived" | "rejected";
export type WorkflowSummary = {
  counts: Record<WorkflowBucket | "all", number>;
  facets: CatalogueListFacets;
};
export type WorkflowPage = Paginated<WorkflowItem> & { offset?: number };
export type WorkflowItem = {
  id: string;
  kind: "PROPERTY" | "AUCTION";
  source: "review" | "catalogue";
  bucket: WorkflowBucket;
  publicId: string | null;
  reviewCaseId: string | null;
  propertyId: string | null;
  propertyPublicId: string | null;
  reference: string;
  propertyReference: string | null;
  title: string;
  city: string | null;
  state: string | null;
  propertyType: string | null;
  bankName: string | null;
  platform: string | null;
  status: AuctionStatus | null;
  startsAt: string | null;
  reserveAmount: string | null;
  currency: string | null;
  updatedAt: string;
  approvalCompleted: number;
  approvalTotal: number;
  /** One status per approval step, in approval order. */
  approvalSteps?: Array<"APPROVED" | "PENDING" | "REJECTED">;
  linkedAuctionCount: number;
  websiteState: WebsiteState;
  websiteVisibility?: WebsiteVisibility;
  updateReady: boolean;
};
export type WorkflowQuery = {
  q?: string;
  city?: string;
  bankName?: string;
  propertyType?: string;
  platform?: string;
  status?: string;
  auctionDateFrom?: string;
  auctionDateTo?: string;
  desk?: WorkflowBucket | "all";
  sort?: string;
  cursor?: string;
  limit?: string;
};
export function listCatalogueWorkflow(
  section: WorkflowSection,
  query: WorkflowQuery = {},
) {
  return apiRequestAuthed<WorkflowPage>(
    "/api/v1/operations/" + section + "/workflow",
    { searchParams: query },
  );
}
export const getWorkflowSummary = cache((section: WorkflowSection) => {
  return apiRequestAuthed<WorkflowSummary>(
    "/api/v1/operations/" + section + "/summary",
    { searchParams: { workflow: "true" } },
  );
});
