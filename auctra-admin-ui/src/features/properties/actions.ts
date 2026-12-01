"use server";

import { revalidatePath } from "next/cache";
import { isApiError } from "@/lib/api/errors";
import {
  archiveProperty,
  publishProperty,
  sendBackPropertyUpdate,
  unpublishProperty,
  editUnpublishedProperty,
  type PublicationUnpublishReasonCode,
} from "@/features/properties/api/publications";
import type { ReviewDraftValues } from "@/features/review/lib/draft";
import type { PublicationReviewCase } from "@/lib/api/types/catalogue";
import { correctionsFromDraft } from "@/features/review/lib/draft";
import { friendlyError } from "@/lib/ui/friendly-notice";

export type PublicationActionState = {
  ok: boolean;
  message: string;
  /** Someone changed the property first; reload it before trying again. */
  stale?: boolean;
};

function toState(error: unknown, fallback: string): PublicationActionState {
  return {
    ok: false,
    message: friendlyError(error, fallback),
    stale: isApiError(error) && error.code === "VERSION_CONFLICT",
  };
}

function revalidateCatalogue(publicId?: string) {
  revalidatePath("/admin");
  revalidatePath("/admin/properties");
  revalidatePath("/admin/auctions");
  revalidatePath("/admin/auctions/[publicId]", "page");
  if (publicId) {
    revalidatePath(`/admin/properties/${publicId}`);
  }
}

export async function publishPropertyAction(input: {
  propertyId: string;
  publicId: string;
  version: number;
  update?: boolean;
  reviewCase?: PublicationReviewCase;
}): Promise<PublicationActionState> {
  try {
    await publishProperty(input.propertyId, input.version, input.reviewCase);
    revalidateCatalogue(input.publicId);
    return {
      ok: true,
      message: input.update
        ? "Property and auction update published."
        : "Property and auction published.",
    };
  } catch (error) {
    return toState(error, "Couldn't publish this property.");
  }
}

export async function unpublishPropertyAction(input: {
  propertyId: string;
  publicId: string;
  version: number;
  reasonCode: PublicationUnpublishReasonCode;
  reasonNote?: string;
}): Promise<PublicationActionState> {
  try {
    await unpublishProperty(
      input.propertyId,
      input.version,
      input.reasonCode,
      input.reasonNote,
    );
    revalidateCatalogue(input.publicId);
    return {
      ok: true,
      message: "This property is no longer on the website.",
    };
  } catch (error) {
    return toState(error, "Couldn't take this property off the website.");
  }
}

export async function sendBackPropertyUpdateAction(input: {
  propertyId: string;
  publicId: string;
  version: number;
  note: string;
}): Promise<PublicationActionState> {
  try {
    await sendBackPropertyUpdate(input.propertyId, input.version, input.note);
    revalidateCatalogue(input.publicId);
    revalidatePath("/admin/review");
    return { ok: true, message: "Sent back for changes." };
  } catch (error) {
    return toState(error, "Couldn't send this back for changes.");
  }
}

export async function archivePropertyAction(input: {
  propertyId: string;
  publicId: string;
  version: number;
  reason: string;
}): Promise<PublicationActionState> {
  try {
    await archiveProperty(input.propertyId, input.version, input.reason);
    revalidateCatalogue(input.publicId);
    return { ok: true, message: "Property archived." };
  } catch (error) {
    return toState(error, "Couldn't archive this property.");
  }
}

export async function editUnpublishedPropertyAction(input: {
  propertyId: string;
  publicId: string;
  version: number;
  values: ReviewDraftValues;
  originalValues: ReviewDraftValues;
}): Promise<PublicationActionState> {
  try {
    const corrections = correctionsFromDraft(
      input.values,
      input.originalValues,
    );
    await editUnpublishedProperty(input.publicId, input.version, corrections);
    revalidateCatalogue(input.publicId);
    return { ok: true, message: "Changes saved." };
  } catch (error) {
    return toState(error, "Couldn't save these changes.");
  }
}
