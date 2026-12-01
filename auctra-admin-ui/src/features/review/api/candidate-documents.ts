import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import type { OperationsCandidateDetail } from "@/lib/api/types/review";

/** PATCH /api/v1/operations/candidates/:id/documents/:checksumSha256/visibility */
export async function setCandidateDocumentVisibility(
  candidateId: string,
  checksumSha256: string,
  body: { version: number; isDeleted: boolean },
) {
  return apiRequestAuthed<OperationsCandidateDetail>(
    `/api/v1/operations/candidates/${encodeURIComponent(candidateId)}/documents/${checksumSha256}/visibility`,
    { method: "PATCH", body },
  );
}
