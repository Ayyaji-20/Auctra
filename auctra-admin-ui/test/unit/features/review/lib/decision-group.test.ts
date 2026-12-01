import { describe, expect, it } from "vitest";
import { decisionGroupId } from "@/features/review/lib/decision-group";
import type { ReviewCaseApprovalStep } from "@/lib/api/types/review";

function step(groupId: string, level: number, status = "PENDING"): ReviewCaseApprovalStep {
  return {
    id: groupId,
    cycle: 1,
    level,
    groupId,
    name: groupId,
    status,
    decidedById: null,
    decidedAt: null,
    reasonNote: null,
  };
}

describe("decisionGroupId", () => {
  it("omits groupId when a single step is pending", () => {
    expect(decisionGroupId([step("a", 1)], ["a"])).toBeUndefined();
  });

  it("sends the caller's lowest pending group when several steps are pending", () => {
    expect(
      decisionGroupId([step("a", 2), step("b", 1), step("c", 3, "APPROVED")], ["b", "a"]),
    ).toBe("b");
  });
});
