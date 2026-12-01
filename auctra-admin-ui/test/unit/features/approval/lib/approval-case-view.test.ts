import { beforeEach, describe, expect, it, vi } from "vitest";
import { getReviewApprovalWorkspace } from "@/features/review/api/review-approval";
import { getReviewCase } from "@/lib/api/resources/review-cases";
import { loadApprovalCaseView } from "@/features/approval/lib/approval-case-view";
import { approvalWorkspace } from "../../../../helpers/approval-workspace";

vi.mock("@/features/review/api/review-approval", () => ({
  getReviewApprovalWorkspace: vi.fn(),
}));
vi.mock("@/lib/api/resources/review-cases", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/api/resources/review-cases")
  >()),
  getReviewCase: vi.fn(),
}));
beforeEach(() => vi.clearAllMocks());
describe("approval case entry points", () => {
  it("uses one shared workspace for a pending pair", async () => {
    const detail = approvalWorkspace();
    vi.mocked(getReviewApprovalWorkspace).mockResolvedValue(detail);
    expect(
      (await loadApprovalCaseView(detail.reviewCase.id, true)).workspace,
    ).toBe(detail);
    expect(getReviewCase).not.toHaveBeenCalled();
  });
  it.each(["property", "auction"] as const)(
    "keeps a returned %s in the shared wizard after the round ends",
    async (kind) => {
      const detail = approvalWorkspace();
      detail.approval!.approvalInProgress = false;
      detail.approval!.submittedForApprovalAt = null;
      detail.workspace.subjects[kind].status = "CHANGES_REQUESTED";
      detail.approval!.returnedSubjects = [
        kind === "property" ? "PROPERTY" : "AUCTION",
      ];
      vi.mocked(getReviewApprovalWorkspace).mockResolvedValue(detail);
      expect(
        (await loadApprovalCaseView(detail.reviewCase.id, true)).workspace,
      ).toBe(detail);
      expect(getReviewCase).not.toHaveBeenCalled();
    },
  );
  it.each(["APPROVED", "REJECTED", "SUPERSEDED"] as const)(
    "keeps %s records out of the pending wizard",
    async (status) => {
      const detail = approvalWorkspace();
      detail.reviewCase.status = status;
      vi.mocked(getReviewApprovalWorkspace).mockResolvedValue(detail);
      expect(
        (await loadApprovalCaseView(detail.reviewCase.id, true)).workspace,
      ).toBeNull();
    },
  );
  it("keeps rejected tabs on their existing detail screen", async () => {
    const detail = approvalWorkspace();
    vi.mocked(getReviewCase).mockResolvedValue(detail);
    expect(
      (await loadApprovalCaseView(detail.reviewCase.id, true, "rejected"))
        .workspace,
    ).toBeNull();
    expect(getReviewApprovalWorkspace).not.toHaveBeenCalled();
  });
  it("does not replace workspace failures with legacy approval controls", async () => {
    const error = new Error("backend unavailable");
    vi.mocked(getReviewApprovalWorkspace).mockRejectedValue(error);
    await expect(loadApprovalCaseView("case-1", true)).rejects.toBe(error);
    expect(getReviewCase).not.toHaveBeenCalled();
  });
  it("leaves ordinary reviewer access on the existing detail view", async () => {
    vi.mocked(getReviewCase).mockResolvedValue(approvalWorkspace());
    expect((await loadApprovalCaseView("case-1", false)).workspace).toBeNull();
    expect(getReviewApprovalWorkspace).not.toHaveBeenCalled();
  });
});
