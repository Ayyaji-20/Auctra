import { describe, expect, it } from "vitest";
import { reviewDraftAccess } from "@/features/review/lib/draft-access";
import type { ReviewCaseDetail } from "@/lib/api/types/review";

const step = (level: number, groupId: string, status = "PENDING") => ({
  id: `s${level}`,
  cycle: 1,
  level,
  groupId,
  name: `Level ${level}`,
  status,
  decidedById: null,
  decidedAt: null,
  reasonNote: null,
});

function detail(items: ReturnType<typeof step>[] = []) {
  return {
    reviewCase: { status: "OPEN" },
    approval: { cycle: 1, submittedForApprovalAt: null, items },
  } as unknown as ReviewCaseDetail;
}

const reviewer = { permissions: ["candidate:review"], groups: [] };
const approver = {
  permissions: ["candidate:approve"],
  groups: [{ id: "g1", code: "APPROVERS", name: "Approvers" }],
};

function access(
  d: ReviewCaseDetail,
  who: { permissions: string[]; groups: { id: string; code: string; name: string }[] },
  extra: Partial<Parameters<typeof reviewDraftAccess>[0]> = {},
) {
  return reviewDraftAccess({
    detail: d,
    hasCandidate: true,
    workspaceFrom: "review",
    ...who,
    ...extra,
  });
}

describe("review draft access", () => {
  it("lets a steward edit and submit an open case before approval", () => {
    expect(access(detail(), reviewer)).toMatchObject({
      mayEditFields: true,
      canSubmit: true,
      canDecide: false,
      approvalWorkspace: false,
    });
  });

  it("locks the steward out once approval has started", () => {
    expect(access(detail([step(1, "g1")]), reviewer)).toMatchObject({
      mayEditFields: false,
      canSubmit: false,
    });
  });

  it("lets the approver of the pending level decide from the properties workspace", () => {
    expect(
      access(detail([step(1, "g1")]), approver, { workspaceFrom: "properties" }),
    ).toMatchObject({ approvalWorkspace: true, mayEditFields: true, canDecide: true });
  });

  it("waits for lower levels before a higher-level approver can decide", () => {
    const result = access(
      detail([step(1, "other"), step(2, "g1")]),
      approver,
      { workspaceFrom: "properties" },
    );
    expect(result.canDecide).toBe(false);
    expect(result.waitingOnGroup).not.toBeNull();
  });

  it("is read-only without a candidate or once the case closed", () => {
    expect(access(detail(), reviewer, { hasCandidate: false }).mayEditFields).toBe(false);
    const closed = {
      ...detail(),
      reviewCase: { status: "APPROVED" },
    } as unknown as ReviewCaseDetail;
    expect(access(closed, reviewer).canSubmit).toBe(false);
  });

  it("defers to the scoped editor in the paired wizard", () => {
    expect(
      access(detail([step(1, "g1")]), approver, { scopedEditor: { eligible: true } }),
    ).toMatchObject({ approvalWorkspace: true, mayEditFields: true, canSubmit: false, canDecide: false });
  });
});
