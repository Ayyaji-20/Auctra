import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import type { Paginated } from "@/lib/api/types/common";

export type SourceListingSummary = {
  sourceListingId: string;
  sourceId: string;
  sourceCode: string;
  sourceRecordId: string | null;
  sourceUrl: string | null;
  status: string;
  version: number;
  staleSinceRunId: string | null;
  lastSeenAt: string;
  firstSeenAt: string;
  property: {
    propertyId: string;
    publicId: string;
    propertyTypeCode: string;
    addressLine: string;
    city: string;
    stateCode: string;
    title: string | null;
  };
};

export type SourceListingListQuery = {
  status?: string;
  sourceId?: string;
  city?: string;
  cursor?: string;
  limit?: string;
};

/** Lists ops source listings (default STALE_CANDIDATE). */
export async function listSourceListings(
  query: SourceListingListQuery = {},
): Promise<Paginated<SourceListingSummary>> {
  return apiRequestAuthed("/api/v1/operations/sourceListings", {
    searchParams: {
      status: query.status,
      sourceId: query.sourceId,
      city: query.city,
      cursor: query.cursor,
      limit: query.limit,
    },
  });
}
