import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import type { OperationsReferenceData } from "@/lib/reference-data";

export type { OperationsReferenceData, ReferenceOption } from "@/lib/reference-data";
export { FALLBACK_OPERATIONS_REFERENCE_DATA } from "@/lib/reference-data";

/** GET /api/v1/operations/reference-data */
export async function getOperationsReferenceData() {
  return apiRequestAuthed<OperationsReferenceData>(
    "/api/v1/operations/reference-data",
  );
}
