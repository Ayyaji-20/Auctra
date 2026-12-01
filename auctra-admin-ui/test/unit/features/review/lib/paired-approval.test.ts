import { describe, expect, it } from "vitest";
import { approvalWorkspace } from "../../../../helpers/approval-workspace";
import {
  formatApproverGroupName,
  pairDecisionBody,
  pairSubmissionBody,
} from "@/features/review/lib/paired-approval";
import {
  primaryWorkspaceCandidate,
  scopedDraftBody,
} from "@/features/review/lib/paired-draft";
import { draftFromDetail, primaryContribution } from "@/features/review/lib/draft";

describe("paired review identity and draft handling", () => {
  it("selects the latest queued observation rather than the first row", () => {
    const detail = approvalWorkspace();
    expect(primaryWorkspaceCandidate(detail)).toEqual({
      candidateId: "new-candidate",
      version: 7,
    });
    expect(primaryContribution(detail.contributions)?.candidateId).toBe(
      "new-candidate",
    );
    detail.contributions!.reverse();
    detail.workspace.candidateVersions.reverse();
    expect(primaryWorkspaceCandidate(detail)?.candidateId).toBe(
      "new-candidate",
    );
  });
  it("uses the backend's descending ID tie-break for matching timestamps", () => {
    const detail = approvalWorkspace();
    detail.contributions![1].observedAt = detail.contributions![0].observedAt;
    expect(primaryWorkspaceCandidate(detail)?.candidateId).toBe(
      "old-candidate",
    );
    expect(primaryContribution(detail.contributions)?.candidateId).toBe(
      "old-candidate",
    );
  });
  it("refuses to guess a primary observation when metadata is missing", () => {
    const detail = approvalWorkspace();
    detail.contributions![1].observedAt = undefined;
    expect(() => primaryWorkspaceCandidate(detail)).toThrow(
      "metadata is incomplete",
    );
  });
  it.each(["property", "auction"] as const)(
    "saves only the %s with exact current references",
    (step) => {
      const detail = approvalWorkspace();
      const original = draftFromDetail(detail);
      const values = {
        ...original,
        title: "New title",
        bankBranch: "New branch",
      };
      const body = scopedDraftBody(detail, step, values, original);
      expect(body.candidateId).toBe("new-candidate");
      expect(body.candidateVersion).toBe(7);
      expect(body.subjectId).toBe(detail.workspace.subjects[step].id);
      expect(Object.keys(body.corrections)).toEqual([step]);
      expect(body.cycle).toBe(1);
      expect(body.version).toBe(10);
    },
  );
  it("never fabricates missing approval IDs or revisions", () => {
    const detail = approvalWorkspace();
    detail.workspace.subjects.property.id = null;
    expect(() => pairDecisionBody(detail)).toThrow("isn't ready to approve");
    expect(() => pairSubmissionBody(detail)).toThrow("isn't ready to approve");
    detail.workspace.subjects.property.revision = null;
    detail.workspace.subjects.property.contentHash = null;
    expect(pairSubmissionBody(detail).subjects.property).toEqual({
      id: null,
      revision: null,
      contentHash: null,
    });
  });
  it("copies both reviewed references and every candidate version into one decision", () => {
    const detail = approvalWorkspace();
    const body = pairDecisionBody(detail, "legal-group");
    expect(body.subjects.property).toEqual({
      id: "property-subject",
      revision: 2,
      contentHash: "a".repeat(64),
    });
    expect(body.candidateVersions).toEqual(detail.workspace.candidateVersions);
    expect(body.groupId).toBe("legal-group");
  });
  it.each([
    ["Bank", "Bank Admin"],
    ["Finance", "Finance Admin"],
    ["Legal", "Legal Admin"],
    ["Risk Committee", "Risk Committee"],
  ])("preserves the requested %s display name", (input, expected) => {
    expect(formatApproverGroupName(input)).toBe(expected);
  });
});
