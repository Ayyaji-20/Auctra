import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import type { CatalogueAuctionDetail } from "@/lib/api/types/catalogue";

/** GET /api/v1/operations/auctions/:publicId */
export async function getCatalogueAuction(publicId: string) {
  return apiRequestAuthed<CatalogueAuctionDetail>(
    `/api/v1/operations/auctions/${encodeURIComponent(publicId)}`,
  );
}
