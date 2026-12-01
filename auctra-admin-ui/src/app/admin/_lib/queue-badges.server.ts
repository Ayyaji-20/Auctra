import "server-only";
import type { AdminQueueBadges, QueueBadgesResult } from "@/config/navigation";
import { loadResult } from "@/lib/api/load-result";
import { getWorkflowSummary } from "@/lib/api/resources/catalogue-workflow";
import { listReviewCases } from "@/lib/api/resources/review-cases";
import { listSourceListings } from "@/lib/api/resources/source-listings";
import { listLeads } from "@/lib/api/resources/leads";
import {
  canAccessCatalogue,
  canPublishProperties,
  canReviewCandidates,
  canApproveCandidates,
  canReadLeads,
} from "@/lib/auth/permissions";
import { toReviewQuery, pendingApprovalQuery } from "@/features/review/lib/queue-queries";
export async function loadQueueBadges(
  permissions: string[],
  groupCodes: string[],
): Promise<QueueBadgesResult> {
  const review = canReviewCandidates(permissions),
    approve = canApproveCandidates(permissions),
    catalogue = canAccessCatalogue(groupCodes, permissions),
    publish = canPublishProperties(permissions),
    leads = canReadLeads(permissions);
  const badges: AdminQueueBadges = {},
    unavailable: Array<keyof AdminQueueBadges> = [];
  const requests: Array<Promise<void>> = [];
  async function count(
    key: keyof AdminQueueBadges,
    request: () => Promise<number>,
  ) {
    const result = await loadResult(
      request,
      "Unable to load navigation counts.",
    );
    if (result.ok) badges[key] = result.data;
    else unavailable.push(key);
  }
  if (catalogue || publish)
    requests.push(
      count(
        "properties",
        async () => (await getWorkflowSummary("properties")).counts.all,
      ),
    );
  if (catalogue)
    requests.push(
      count(
        "auctions",
        async () => (await getWorkflowSummary("auctions")).counts.all,
      ),
    );
  if (review || approve)
    requests.push(
      count("review", async () => {
        const result = await listReviewCases({
          ...(review ? toReviewQuery() : pendingApprovalQuery(false)),
          limit: "0",
        });
        if (typeof result.total !== "number")
          throw new Error("Review count unavailable");
        return result.total;
      }),
    );
  if (review)
    requests.push(
      count("intervention", async () => {
        const result = await listSourceListings({
          status: "STALE_CANDIDATE",
          limit: "0",
        });
        if (typeof result.total !== "number")
          throw new Error("Intervention count unavailable");
        return result.total;
      }),
    );
  if (leads)
    requests.push(
      count("unassignedLeads", async () => {
        const result = await listLeads();
        if (typeof result.total !== "number")
          throw new Error("Lead count unavailable");
        return result.total;
      }),
    );
  await Promise.all(requests);
  return { badges, unavailable };
}
