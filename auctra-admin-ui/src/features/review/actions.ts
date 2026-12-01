"use server";

import { revalidatePath } from "next/cache";
import { isApiError } from "@/lib/api/errors";
import { setCandidateDocumentVisibility } from "@/features/review/api/candidate-documents";
import {
  correctCandidate,
  decideReviewCase,
  getReviewCase,
  submitReviewCase,
} from "@/lib/api/resources/review-cases";
import { getReviewApprovalWorkspace, saveReviewApprovalDraft, submitReviewApprovalPair } from "@/features/review/api/review-approval";
import { pairSubmissionBody } from "@/features/review/lib/paired-approval";
import { primaryWorkspaceCandidate, scopedDraftBody } from "@/features/review/lib/paired-draft";
import { getCatalogueProperty } from "@/features/catalogue/api/properties";
import { correctionsFromDraft } from "@/features/review/lib/draft";
import { friendlyError } from "@/lib/ui/friendly-notice";
import type { ReviewDraftValues } from "@/features/review/lib/draft";
import type {
  ReviewDecision,
  ReviewDecisionReasonCode,
} from "@/lib/api/types/review";

export type ReviewActionState = {
  ok: boolean;
  message: string;
  /** Someone changed the listing first; reload it before trying again. */
  stale?: boolean;
};

function toState(error: unknown, fallback: string): ReviewActionState {
  return {
    ok: false,
    message: friendlyError(error, fallback),
    stale: isApiError(error) && error.code === "VERSION_CONFLICT",
  };
}

/** PATCH /candidates/:id with the data-entry draft. */
export async function saveCandidateDraftAction(input: {
  reviewCaseId: string;
  candidateId: string;
  version: number;
  values: ReviewDraftValues;
  originalValues: ReviewDraftValues;
}): Promise<ReviewActionState & { version?: number }> {
  let savedSubject = false;
  try {
    let workspace = await getReviewApprovalWorkspace(input.reviewCaseId);
    const primary = primaryWorkspaceCandidate(workspace);
    if (!primary || primary.candidateId !== input.candidateId || primary.version !== input.version)
      return {
        ok: false,
        message: "This listing was updated. Reload the page, then save again.",
        stale: true,
      };
    if (workspace.workspace.subjects.property.id || workspace.workspace.subjects.auction.id) {
      // Only a subject that was sent back can be edited; the other stays as is.
      const returned = workspace.approval?.returnedSubjects ?? [];
      for (const step of ["property", "auction"] as const) {
        if (
          returned.length > 0 &&
          !returned.includes(step === "property" ? "PROPERTY" : "AUCTION")
        ) {
          continue;
        }
        const body = scopedDraftBody(workspace, step, input.values, input.originalValues);
        workspace = await saveReviewApprovalDraft(input.reviewCaseId, body);
        savedSubject = true;
      }
      revalidateReview(input.reviewCaseId);
      return { ok: true, message: "Saved.", version: primaryWorkspaceCandidate(workspace)?.version };
    }
    const saved = await correctCandidate(input.candidateId, {
      version: input.version,
      reasonCode: "DATA_FIX",
      corrections: correctionsFromDraft(input.values, input.originalValues),
    });
    revalidateReview(input.reviewCaseId);
    return {
      ok: true,
      message: "Saved.",
      version: saved.candidate.version,
    };
  } catch (error) {
    const state = toState(error, "Couldn't save these changes.");
    // The property is saved separately from the auction: if only the first went
    // through, the page holds old versions and must reload.
    return savedSubject ? { ...state, stale: true } : state;
  }
}

/** Saves the draft, then records an APPROVE decision (case must already be submitted). */
export async function approveReviewCaseAction(input: {
  reviewCaseId: string;
  candidateId: string;
  candidateVersion: number;
  caseVersion: number;
  values: ReviewDraftValues;
  originalValues: ReviewDraftValues;
  groupId?: string;
}): Promise<ReviewActionState> {
  const saved = await saveCandidateDraftAction({
    reviewCaseId: input.reviewCaseId,
    candidateId: input.candidateId,
    version: input.candidateVersion,
    values: input.values,
    originalValues: input.originalValues,
  });
  if (!saved.ok) {
    return saved;
  }
  // Correction bumps the open review-case version — never reuse the pre-save value.
  let current;
  try {
    current = await getReviewCase(input.reviewCaseId);
  } catch (error) {
    return toState(error, "Couldn't approve this listing.");
  }
  return decideReviewCaseAction({
    reviewCaseId: input.reviewCaseId,
    version: current.reviewCase.version,
    decision: "APPROVE",
    reasonCode: "DATA_REVIEWED",
    groupId: input.groupId,
  });
}

/** Saves the draft, then submits for approval with the post-save case version. */
export async function submitReviewCaseWithDraftAction(input: {
  reviewCaseId: string;
  candidateId: string;
  candidateVersion: number;
  values: ReviewDraftValues;
  originalValues: ReviewDraftValues;
}): Promise<ReviewActionState & { candidateVersion?: number }> {
  const saved = await saveCandidateDraftAction({
    reviewCaseId: input.reviewCaseId,
    candidateId: input.candidateId,
    version: input.candidateVersion,
    values: input.values,
    originalValues: input.originalValues,
  });
  if (!saved.ok) {
    return saved;
  }
  let current;
  try {
    current = await getReviewCase(input.reviewCaseId);
  } catch (error) {
    return toState(error, "Couldn't send this for approval.");
  }
  const submitted = await submitReviewCaseAction(
    input.reviewCaseId,
    current.reviewCase.version,
  );
  if (!submitted.ok) {
    return submitted;
  }
  return {
    ok: true,
    message: submitted.message,
    candidateVersion: saved.version,
  };
}

/** POST /reviewCases/:id/submit — Data Entry sends the case for approval. */
export async function submitReviewCaseAction(
  reviewCaseId: string,
  version: number,
  reasonNote?: string,
): Promise<ReviewActionState> {
  try {
    const workspace = await getReviewApprovalWorkspace(reviewCaseId);
    if (workspace.workspace.caseVersion !== version)
      return {
        ok: false,
        message:
          "This listing was updated. Reload the page, then send it again.",
        stale: true,
      };
    if (workspace.mergedDraft.auction) {
      await submitReviewApprovalPair(reviewCaseId, pairSubmissionBody(workspace, reasonNote));
    } else {
      await submitReviewCase(reviewCaseId, { version, reasonNote });
    }
    revalidateReview(reviewCaseId);
    return { ok: true, message: "Sent for approval." };
  } catch (error) {
    return toState(error, "Couldn't send this for approval.");
  }
}

function revalidateReview(reviewCaseId: string) {
  revalidatePath(`/admin/review/${reviewCaseId}`);
  revalidatePath("/admin/review");
  revalidatePath("/admin");
  revalidatePath("/admin/properties");
  revalidatePath("/admin/auctions");
}

/** Soft-hide a scraped document or image (S3 object is kept). */
export async function hideCandidateDocumentAction(input: {
  reviewCaseId: string;
  candidateId: string;
  checksumSha256: string;
  version: number;
}): Promise<ReviewActionState & { version?: number }> {
  try {
    const result = await setCandidateDocumentVisibility(
      input.candidateId,
      input.checksumSha256,
      { version: input.version, isDeleted: true },
    );
    revalidateReview(input.reviewCaseId);
    return {
      ok: true,
      message: "File removed.",
      version: result.candidate.version,
    };
  } catch (error) {
    return toState(error, "Couldn't remove this file.");
  }
}

export async function decideReviewCaseAction(input: {
  reviewCaseId: string;
  version: number;
  decision: ReviewDecision;
  reasonNote?: string;
  reasonCode?: ReviewDecisionReasonCode;
  groupId?: string;
}): Promise<ReviewActionState> {
  try {
    await decideReviewCase(input.reviewCaseId, {
      version: input.version,
      decision: input.decision,
      reasonNote: input.reasonNote,
      reasonCode: input.reasonCode,
      groupId: input.groupId,
    });
    revalidateReview(input.reviewCaseId);
    return {
      ok: true,
      message:
        input.decision === "REJECT"
          ? "Listing rejected."
          : input.decision === "REQUEST_CHANGES"
            ? "Sent back for changes."
            : input.decision === "APPROVE"
              ? "Approved."
              : "Saved.",
    };
  } catch (error) {
    return toState(error, "Couldn't save this decision.");
  }
}

export async function getCataloguePropertyAction(publicId: string) {
  try {
    return await getCatalogueProperty(publicId);
  } catch (error) {
    console.error(error);
    return null;
  }
}
