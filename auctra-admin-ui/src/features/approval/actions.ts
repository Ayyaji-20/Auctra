"use server";

import { revalidatePath } from "next/cache";
import { isApiError } from "@/lib/api/errors";
import {
  saveReviewApprovalDraft,
  approveReviewPair,
  decideReviewSubject,
} from "@/features/review/api/review-approval";
import type {
  ReviewCaseApprovalWorkspace,
  ReviewPairApprovalBody,
  ReviewSubjectDecisionBody,
  ReviewWorkspaceSaveBody,
} from "@/lib/api/types/approval";
import { getSessionAccess } from "@/lib/api/server-session";
import {
  canApproveCandidates,
  canReviewCandidates,
} from "@/lib/auth/permissions";
import { getReviewApprovalWorkspace } from "@/features/review/api/review-approval";
import { decideReviewCase } from "@/lib/api/resources/review-cases";
import { friendlyError, friendlyNotice } from "@/lib/ui/friendly-notice";

export type ApprovalSaveResult =
  | { ok: true; detail: ReviewCaseApprovalWorkspace }
  | {
      ok: false;
      message: string;
      code: string | null;
      requestId: string | null;
    };

export type ApprovalActionResult =
  | { ok: true; approvalComplete?: boolean }
  | { ok: false; message: string; stale?: boolean; requestId: string | null };

function revalidateApproval(reviewCaseId: string) {
  revalidatePath(`/admin/properties/case/${reviewCaseId}`);
  revalidatePath(`/admin/auctions/case/${reviewCaseId}`);
  revalidatePath(`/admin/properties`);
  revalidatePath(`/admin/auctions`);
  revalidatePath(`/admin`);
}

function toActionResult(
  error: unknown,
  fallback: string,
): ApprovalActionResult {
  if (isApiError(error)) {
    // Only a version conflict is fixed by reloading; other 409s explain a rule.
    const stale = error.code === "VERSION_CONFLICT";
    return {
      ok: false,
      message: friendlyError(error, fallback),
      stale,
      requestId: error.requestId ?? null,
    };
  }
  return { ok: false, message: friendlyNotice(fallback), requestId: null };
}

/** PATCH /approval-workspace/draft — save one subject's corrections. */
export async function saveApprovalSubjectAction(
  reviewCaseId: string,
  body: ReviewWorkspaceSaveBody,
): Promise<ApprovalSaveResult> {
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
        message: "You don't have permission to edit this.",
        code: "FORBIDDEN",
        requestId: null,
      };
    }
    const detail = await saveReviewApprovalDraft(reviewCaseId, body);
    revalidateApproval(reviewCaseId);
    return { ok: true, detail };
  } catch (error) {
    return {
      ok: false,
      message: friendlyError(error, "Couldn't save these changes."),
      code: isApiError(error) ? error.code : null,
      requestId: isApiError(error) ? (error.requestId ?? null) : null,
    };
  }
}

/** POST /approval-workspace/approve — final paired approval by the actor's eligible group. */
export async function approvePairAction(
  reviewCaseId: string,
  body: ReviewPairApprovalBody,
): Promise<ApprovalActionResult> {
  try {
    const session = await getSessionAccess();
    if (session.status !== "ok" || !canApproveCandidates(session.permissions))
      return {
        ok: false,
        message: "You don't have permission to approve this.",
        requestId: null,
      };
    const detail = await approveReviewPair(reviewCaseId, body);
    revalidateApproval(reviewCaseId);
    return {
      ok: true,
      approvalComplete:
        detail.reviewCase.status === "APPROVED" ||
        detail.reviewCase.awaitingPublish === true,
    };
  } catch (error) {
    return toActionResult(error, "Couldn't approve this property and auction.");
  }
}

/** POST /approval-workspace/subject-decisions — scoped reject or request-changes. */
export async function decideSubjectAction(
  reviewCaseId: string,
  body: ReviewSubjectDecisionBody,
): Promise<ApprovalActionResult> {
  try {
    const session = await getSessionAccess();
    if (session.status !== "ok" || !canApproveCandidates(session.permissions))
      return {
        ok: false,
        message: "You don't have permission to approve this.",
        requestId: null,
      };
    await decideReviewSubject(reviewCaseId, body);
    revalidateApproval(reviewCaseId);
    return { ok: true };
  } catch (error) {
    return toActionResult(error, "Couldn't save this decision.");
  }
}

export async function requestLegacyResubmissionAction(
  reviewCaseId: string,
  body: { version: number; groupId?: string; reasonNote: string },
): Promise<ApprovalActionResult> {
  try {
    const session = await getSessionAccess();
    if (session.status !== "ok" || !canApproveCandidates(session.permissions))
      return {
        ok: false,
        message: "You don't have permission to approve this.",
        requestId: null,
      };
    const current = await getReviewApprovalWorkspace(reviewCaseId);
    if (
      current.workspace.caseVersion !== body.version ||
      current.workspace.subjects.property.status !== "UNKNOWN" ||
      current.workspace.subjects.auction.status !== "UNKNOWN"
    )
      return {
        ok: false,
        stale: true,
        message: "This listing was updated. Reload the page, then try again.",
        requestId: null,
      };
    await decideReviewCase(reviewCaseId, {
      ...body,
      decision: "REQUEST_CHANGES",
    });
    revalidateApproval(reviewCaseId);
    return { ok: true };
  } catch (error) {
    return toActionResult(
      error,
      "Couldn't send this back for another review.",
    );
  }
}

export async function refreshApprovalWorkspaceAction(reviewCaseId: string) {
  return getReviewApprovalWorkspace(reviewCaseId);
}
