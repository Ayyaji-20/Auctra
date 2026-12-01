import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/api/resources/review-cases", () => ({
  decideReviewCase: vi.fn(),
  getReviewCase: vi.fn(),
  correctCandidate: vi.fn(),
  submitReviewCase: vi.fn(),
}));
vi.mock("@/features/review/api/review-approval", () => ({
  getReviewApprovalWorkspace: vi.fn(),
  saveReviewApprovalDraft: vi.fn(),
  submitReviewApprovalPair: vi.fn(),
}));

import { ApiError } from "@/lib/api/errors";
import { decideReviewCase } from "@/lib/api/resources/review-cases";
import { decideReviewCaseAction } from "@/features/review/actions";

const conflict = (code: string) =>
  new ApiError({ message: "Conflict", status: 409, code, retryable: false });

beforeEach(() => {
  vi.mocked(decideReviewCase).mockReset();
});

describe("review decision results", () => {
  it("marks a version conflict as stale so the page reloads", async () => {
    vi.mocked(decideReviewCase).mockImplementation(async () => { throw conflict("VERSION_CONFLICT"); });
    const result = await decideReviewCaseAction({
      reviewCaseId: "case-1",
      version: 3,
      decision: "REJECT",
    });
    expect(result).toMatchObject({ ok: false, stale: true });
  });

  it("does not ask for a reload on a rule conflict", async () => {
    vi.mocked(decideReviewCase).mockImplementation(async () => {
      throw conflict("REVIEW_CASE_PAIRED_WORKSPACE_REQUIRED");
    });
    const result = await decideReviewCaseAction({
      reviewCaseId: "case-1",
      version: 3,
      decision: "REJECT",
    });
    expect(result).toMatchObject({ ok: false, stale: false });
  });
});
