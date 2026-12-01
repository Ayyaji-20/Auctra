import { apiRequestAuthed } from "@/lib/api/authenticated-request";

export type MintCandidateUploadInput = {
  version: number;
  assetKind: "DOCUMENT" | "PHOTO";
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  checksumSha256: string;
};

export type MintCandidateUploadResult = {
  assetId: string;
  storageBucket: string;
  storageKey: string;
  uploadUrl: string;
  uploadMethod: "PUT";
  uploadHeaders: Record<string, string>;
  expiresAt: string;
};

export async function mintCandidateDocumentUploadUrl(
  candidateId: string,
  body: MintCandidateUploadInput,
) {
  return apiRequestAuthed<MintCandidateUploadResult>(
    `/api/v1/operations/candidates/${encodeURIComponent(candidateId)}/documents/upload-url`,
    { method: "POST", body },
  );
}

export async function completeCandidateDocumentUpload(
  candidateId: string,
  body: {
    version: number;
    assetId: string;
    checksumSha256?: string;
    byteSize?: number;
  },
) {
  return apiRequestAuthed<{ candidate: { version: number } }>(
    `/api/v1/operations/candidates/${encodeURIComponent(candidateId)}/documents/complete`,
    { method: "POST", body },
  );
}
