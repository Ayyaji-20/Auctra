import { describe, expect, it } from "vitest";
import {
  pendingApprovalQuery,
  withoutAwaitingPublish,
} from "@/features/review/lib/queue-queries";

describe("approval queue", () => {
  it("keeps approval inbox permissions in the backend query", () => {
    expect(pendingApprovalQuery(false)).toEqual({ inbox: "approval" });
    expect(pendingApprovalQuery(true)).toEqual({
      primaryCandidateStatus: "PENDING_APPROVAL",
    });
  });

  it("excludes approved updates held for publication from review previews", () => {
    const pending = { id: "pending", awaitingPublish: false };
    expect(
      withoutAwaitingPublish([pending, { id: "ready", awaitingPublish: true }]),
    ).toEqual([pending]);
  });
});
