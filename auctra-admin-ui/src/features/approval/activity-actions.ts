"use server";

import { getReviewActivity } from "@/features/approval/api/review-activity";
import { getSessionAccess } from "@/lib/api/server-session";
import {
  canApproveCandidates,
  canReviewCandidates,
} from "@/lib/auth/permissions";
import type { ReviewSubjectKind } from "@/lib/api/types/approval";
import type { ReviewActivityPage } from "@/lib/api/types/activity";

export async function loadReviewActivityAction(
  id: string,
  kind: ReviewSubjectKind,
  cursor: string,
): Promise<
  { ok: true; page: ReviewActivityPage } | { ok: false; message: string }
> {
  try {
    const session = await getSessionAccess();
    if (
      session.status !== "ok" ||
      !(
        canApproveCandidates(session.permissions) ||
        canReviewCandidates(session.permissions)
      )
    ) {
      return {
        ok: false,
        message: "You don't have permission to view this activity.",
      };
    }
    return { ok: true, page: await getReviewActivity(id, kind, cursor) };
  } catch {
    return {
      ok: false,
      message: "Couldn't load older activity. Try again.",
    };
  }
}
