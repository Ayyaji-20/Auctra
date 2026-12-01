import { beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import {
  approveReviewPair,
  getReviewApprovalWorkspace,
  saveReviewApprovalDraft,
  submitReviewApprovalPair,
} from "@/features/review/api/review-approval";
import {
  correctCandidate,
  decideReviewCase,
  getReviewCase,
  submitReviewCase,
} from "@/lib/api/resources/review-cases";
import { getSessionAccess } from "@/lib/api/server-session";
import {
  approvePairAction,
  decideSubjectAction,
  requestLegacyResubmissionAction,
} from "@/features/approval/actions";
import {
  saveCandidateDraftAction,
  submitReviewCaseWithDraftAction,
} from "@/features/review/actions";
import { publishPropertyAction } from "@/features/properties/actions";
import { publishProperty } from "@/features/properties/api/publications";
import { draftFromDetail } from "@/features/review/lib/draft";
import { pairDecisionBody } from "@/features/review/lib/paired-approval";
import { approvalWorkspace } from "../../../helpers/approval-workspace";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/api/server-session", () => ({ getSessionAccess: vi.fn() }));
vi.mock("@/features/review/api/review-approval", () => ({
  getReviewApprovalWorkspace: vi.fn(),
  saveReviewApprovalDraft: vi.fn(),
  submitReviewApprovalPair: vi.fn(),
  approveReviewPair: vi.fn(),
  decideReviewSubject: vi.fn(),
}));
vi.mock("@/lib/api/resources/review-cases", () => ({
  correctCandidate: vi.fn(),
  getReviewCase: vi.fn(),
  submitReviewCase: vi.fn(),
  decideReviewCase: vi.fn(),
}));
vi.mock("@/features/properties/api/publications", () => ({
  publishProperty: vi.fn(),
  unpublishProperty: vi.fn(),
  sendBackPropertyUpdate: vi.fn(),
  archiveProperty: vi.fn(),
  editUnpublishedProperty: vi.fn(),
}));
beforeEach(() => vi.resetAllMocks());

describe("paired action wiring", () => {
  it.each(["partial", "complete", "waiting-update"])(
    "only offers publication navigation after %s approval",
    async (mode) => {
      vi.mocked(getSessionAccess).mockResolvedValue({
        status: "ok",
        email: "approver@auctra.test",
        displayName: "Approver",
        permissions: ["candidate:approve"],
        groupCodes: ["LEGAL"],
        groups: [],
      });
      const detail = approvalWorkspace();
      if (mode === "complete") detail.reviewCase.status = "APPROVED";
      if (mode === "waiting-update") detail.reviewCase.awaitingPublish = true;
      vi.mocked(approveReviewPair).mockResolvedValue(detail);
      const result = await approvePairAction(
        detail.reviewCase.id,
        pairDecisionBody(detail),
      );
      expect(result).toMatchObject({
        ok: true,
        approvalComplete: mode !== "partial",
      });
      expect(approveReviewPair).toHaveBeenCalledTimes(1);
      expect(publishProperty).not.toHaveBeenCalled();
    },
  );

  it("returns a legacy round only after an explicit request, without inventing subjects", async () => {
    vi.mocked(getSessionAccess).mockResolvedValue({
      status: "ok",
      email: "approver@auctra.test",
      displayName: "Approver",
      permissions: ["candidate:approve"],
      groupCodes: ["LEGAL"],
      groups: [],
    });
    const detail = approvalWorkspace();
    for (const subject of Object.values(detail.workspace.subjects))
      Object.assign(subject, {
        id: null,
        revision: null,
        contentHash: null,
        status: "UNKNOWN",
      });
    vi.mocked(getReviewApprovalWorkspace).mockResolvedValue(detail);
    vi.mocked(decideReviewCase).mockResolvedValue(detail);
    const body = {
      version: 10,
      groupId: "legal-group",
      reasonNote: "Resubmit this older round for paired review",
    };
    expect(
      (await requestLegacyResubmissionAction(detail.reviewCase.id, body)).ok,
    ).toBe(true);
    expect(decideReviewCase).toHaveBeenCalledExactlyOnceWith(
      detail.reviewCase.id,
      { ...body, decision: "REQUEST_CHANGES" },
    );
    expect(submitReviewApprovalPair).not.toHaveBeenCalled();
  });
  it("never uses legacy return to overwrite initialized paired evidence", async () => {
    vi.mocked(getSessionAccess).mockResolvedValue({
      status: "ok",
      email: "approver@auctra.test",
      displayName: "Approver",
      permissions: ["candidate:approve"],
      groupCodes: ["LEGAL"],
      groups: [],
    });
    const detail = approvalWorkspace();
    vi.mocked(getReviewApprovalWorkspace).mockResolvedValue(detail);
    expect(
      (
        await requestLegacyResubmissionAction(detail.reviewCase.id, {
          version: 10,
          reasonNote: "Return",
        })
      ).ok,
    ).toBe(false);
    expect(decideReviewCase).not.toHaveBeenCalled();
  });
  it("initializes a fresh paired submission through the paired endpoint", async () => {
    const before = approvalWorkspace();
    for (const subject of Object.values(before.workspace.subjects)) {
      Object.assign(subject, {
        id: null,
        revision: null,
        contentHash: null,
        status: "UNKNOWN",
      });
    }
    before.workspace.cycle = 0;
    const after = structuredClone(before);
    after.workspace.caseVersion = 11;
    after.reviewCase.version = 11;
    after.workspace.candidateVersions[1].version = 8;
    after.contributions![1].version = 8;
    vi.mocked(getReviewApprovalWorkspace)
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(after);
    vi.mocked(correctCandidate).mockResolvedValue({
      candidate: { id: "new-candidate", version: 8 },
    });
    vi.mocked(getReviewCase).mockResolvedValue(after);
    vi.mocked(submitReviewApprovalPair).mockResolvedValue(after);
    const values = draftFromDetail(before);
    const result = await submitReviewCaseWithDraftAction({
      reviewCaseId: before.reviewCase.id,
      candidateId: "new-candidate",
      candidateVersion: 7,
      values,
      originalValues: values,
    });
    expect(result.ok).toBe(true);
    expect(submitReviewCase).not.toHaveBeenCalled();
    expect(submitReviewApprovalPair).toHaveBeenCalledWith(
      before.reviewCase.id,
      expect.objectContaining({
        version: 11,
        cycle: 0,
        subjects: {
          property: { id: null, revision: null, contentHash: null },
          auction: { id: null, revision: null, contentHash: null },
        },
      }),
    );
  });
  it("uses scoped Save rather than the legacy correction route for an initialized pair", async () => {
    const detail = approvalWorkspace();
    vi.mocked(getReviewApprovalWorkspace).mockResolvedValue(detail);
    vi.mocked(saveReviewApprovalDraft).mockResolvedValue(detail);
    const original = draftFromDetail(detail);
    const result = await saveCandidateDraftAction({
      reviewCaseId: detail.reviewCase.id,
      candidateId: "new-candidate",
      version: 7,
      values: { ...original, title: "Corrected" },
      originalValues: original,
    });
    expect(result.ok).toBe(true);
    expect(correctCandidate).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(saveReviewApprovalDraft)
        .mock.calls.map((call) => Object.keys(call[1].corrections)),
    ).toEqual([["property"], ["auction"]]);
  });
  it("rejects stale rendered candidate versions without saving", async () => {
    const detail = approvalWorkspace();
    vi.mocked(getReviewApprovalWorkspace).mockResolvedValue(detail);
    const values = draftFromDetail(detail);
    const result = await saveCandidateDraftAction({
      reviewCaseId: detail.reviewCase.id,
      candidateId: "new-candidate",
      version: 6,
      values,
      originalValues: values,
    });
    expect(result.ok).toBe(false);
    expect(correctCandidate).not.toHaveBeenCalled();
    expect(saveReviewApprovalDraft).not.toHaveBeenCalled();
  });
  it("passes distinct catalogue and review-case versions to publication", async () => {
    vi.mocked(publishProperty).mockResolvedValue({
      propertyId: "property",
      publicId: "public",
      status: "ACTIVE",
      version: 4,
    });
    expect(
      (
        await publishPropertyAction({
          propertyId: "property",
          publicId: "public",
          version: 3,
          reviewCase: { id: "case", version: 19 },
        })
      ).ok,
    ).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith(
      "/admin/auctions/[publicId]",
      "page",
    );
    expect(revalidatePath).toHaveBeenCalledWith("/admin/properties/public");
    expect(publishProperty).toHaveBeenCalledExactlyOnceWith("property", 3, {
      id: "case",
      version: 19,
    });
  });
  it("checks permission independently for approval server actions", async () => {
    vi.mocked(getSessionAccess).mockResolvedValue({ status: "anonymous" });
    const detail = approvalWorkspace();
    const body = pairDecisionBody(detail);
    expect((await approvePairAction(detail.reviewCase.id, body)).ok).toBe(
      false,
    );
    expect(
      (
        await decideSubjectAction(detail.reviewCase.id, {
          ...body,
          subjectKind: "AUCTION",
          decision: "REJECT",
          reasonNote: "Review",
        })
      ).ok,
    ).toBe(false);
  });
});
