import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import type { CataloguePropertyDetail } from "@/lib/api/types/catalogue";

/** GET /api/v1/operations/properties/:publicId */
export async function getCatalogueProperty(publicId: string) {
  return apiRequestAuthed<CataloguePropertyDetail>(
    `/api/v1/operations/properties/${encodeURIComponent(publicId)}`,
  );
}
