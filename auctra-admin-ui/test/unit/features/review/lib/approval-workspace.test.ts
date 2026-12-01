import { describe, expect, it } from "vitest";
import {
  reviewCaseHref,
  userPendingApprovalStep,
  waitingOnGroupLabel,
  workspaceExitHref,
} from "@/features/review/lib/approval-workspace";

describe("approval workspace helpers", () => {
  const steps = [
    {
      id: "1",
      cycle: 1,
      level: 1,
      groupId: "legal",
      name: "Legal",
      status: "PENDING",
      decidedById: null,
      decidedAt: null,
      reasonNote: null,
    },
    {
      id: "2",
      cycle: 1,
      level: 2,
      groupId: "bank",
      name: "Bank",
      status: "PENDING",
      decidedById: null,
      decidedAt: null,
      reasonNote: null,
    },
  ];

  it("returns the user's pending step when earlier levels are done", () => {
    const ready = [
      { ...steps[0], status: "APPROVED" },
      steps[1],
    ];
    expect(userPendingApprovalStep(ready, ["bank"], false)?.name).toBe("Bank");
    expect(userPendingApprovalStep(steps, ["legal"], false)?.name).toBe("Legal");
  });

  it("waits on earlier groups when the user has no pending step", () => {
    expect(waitingOnGroupLabel(steps, ["bank"], false)).toBe("Legal");
  });

  it("builds property review links with from=properties", () => {
    expect(reviewCaseHref("abc", "properties")).toBe(
      "/admin/review/abc?from=properties",
    );
  });

  it("builds exit hrefs for catalogue tabs", () => {
    expect(workspaceExitHref("properties")).toBe(
      "/admin/properties?tab=awaiting",
    );
    expect(workspaceExitHref("properties", "rejected")).toBe(
      "/admin/properties?tab=rejected",
    );
    expect(workspaceExitHref("auctions")).toBe("/admin/auctions?tab=awaiting");
    expect(workspaceExitHref("auctions", "rejected")).toBe(
      "/admin/auctions?tab=rejected",
    );
  });
});
