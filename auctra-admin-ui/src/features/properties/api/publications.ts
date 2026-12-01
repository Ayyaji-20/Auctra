import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import type { PublicationReviewCase } from "@/lib/api/types/catalogue";
import type { ReviewContribution } from "@/lib/api/types/review";

export type PublicationUnpublishReasonCode =
  | "OPERATOR_DECISION"
  | "WITHDRAWN"
  | "DATA_ISSUE"
  | "OTHER";

export type PropertyPublicationResult = {
  propertyId: string;
  publicId: string;
  status: string;
  version: number;
};

/** POST /api/v1/operations/properties/:id/publication */
export async function publishProperty(
  propertyId: string,
  version: number,
  reviewCase?: PublicationReviewCase,
) {
  return apiRequestAuthed<PropertyPublicationResult>(
    `/api/v1/operations/properties/${encodeURIComponent(propertyId)}/publication`,
    {
      method: "POST",
      body: {
        action: "PUBLISH",
        version,
        ...(reviewCase !== undefined ? { reviewCase } : {}),
      },
    },
  );
}

export async function unpublishProperty(
  propertyId: string,
  version: number,
  reasonCode: PublicationUnpublishReasonCode,
  reasonNote?: string,
) {
  return apiRequestAuthed<PropertyPublicationResult>(
    `/api/v1/operations/properties/${encodeURIComponent(propertyId)}/publication`,
    {
      method: "POST",
      body: { action: "UNPUBLISH", version, reasonCode, reasonNote },
    },
  );
}

/** Sends an approved update that is waiting to be published back to the steward. */
export async function sendBackPropertyUpdate(
  propertyId: string,
  version: number,
  note: string,
) {
  return apiRequestAuthed<PropertyPublicationResult>(
    `/api/v1/operations/properties/${encodeURIComponent(propertyId)}/publication`,
    { method: "POST", body: { action: "SEND_BACK_UPDATE", version, note } },
  );
}

/** PATCH /api/v1/operations/properties/:id/archive */
export async function archiveProperty(
  propertyId: string,
  version: number,
  reason: string,
) {
  return apiRequestAuthed<PropertyPublicationResult>(
    `/api/v1/operations/properties/${encodeURIComponent(propertyId)}/archive`,
    { method: "PATCH", body: { version, reason } },
  );
}

export async function getPropertyDraft(propertyId: string) {
  return apiRequestAuthed<NonNullable<ReviewContribution["effective"]>>(
    `/api/v1/operations/properties/${encodeURIComponent(propertyId)}/draft`,
    { method: "GET" },
  );
}

export async function editUnpublishedProperty(
  propertyId: string,
  version: number,
  corrections: Record<string, unknown>,
) {
  return apiRequestAuthed<PropertyPublicationResult>(
    `/api/v1/operations/properties/${encodeURIComponent(propertyId)}/edit`,
    {
      method: "PATCH",
      body: { version, reasonCode: "DATA_FIX", corrections },
    },
  );
}
