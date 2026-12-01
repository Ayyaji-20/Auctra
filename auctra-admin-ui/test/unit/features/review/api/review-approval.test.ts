import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import { ApiError } from "@/lib/api/errors";
import { reviewCaseDetailFixtures } from "../../../../helpers/review-case-fixtures";
import {
  approveReviewPair,
  decideReviewSubject,
  getReviewApprovalWorkspace,
  saveReviewApprovalDraft,
  submitReviewApprovalPair,
} from "@/features/review/api/review-approval";
import type {
  ReviewCaseApprovalWorkspace,
  ReviewPairApprovalBody,
  ReviewWorkspaceSubject,
} from "@/lib/api/types/approval";

vi.mock("@/lib/api/authenticated-request", () => ({
  apiRequestAuthed: vi.fn(),
}));

const request = vi.mocked(apiRequestAuthed);
const caseId = "11111111-1111-4111-8111-111111111111";
const pair: ReviewPairApprovalBody = {
  version: 5,
  cycle: 2,
  candidateVersions: [
    { candidateId: "22222222-2222-4222-8222-222222222222", version: 8 },
  ],
  subjects: {
    property: {
      id: "33333333-3333-4333-8333-333333333333",
      revision: 2,
      contentHash: "a".repeat(64),
    },
    auction: {
      id: "44444444-4444-4444-8444-444444444444",
      revision: 1,
      contentHash: "b".repeat(64),
    },
  },
  groupId: "55555555-5555-4555-8555-555555555555",
  reasonCode: "DATA_REVIEWED",
};

function workspace(): ReviewCaseApprovalWorkspace {
  const base = structuredClone(reviewCaseDetailFixtures[caseId]);
  const subject = (kind: "PROPERTY" | "AUCTION"): ReviewWorkspaceSubject => ({
    kind,
    id: null,
    revision: null,
    contentHash: null,
    subjectKey: null,
    snapshotData: null,
    matchesCurrentDraft: null,
    approvalRetained: false,
    status: "UNKNOWN",
  });
  const blocked = { eligible: false, blockers: [] };
  return {
    ...base,
    workspace: {
      caseVersion: base.reviewCase.version,
      cycle: 0,
      candidateVersions: pair.candidateVersions,
      subjects: { property: subject("PROPERTY"), auction: subject("AUCTION") },
      documents: { property: [], auction: [], unassigned: [] },
      signoffs: { current: [], completed: 0, total: 0, eligibleGroupIds: [] },
      actions: {
        edit: blocked,
        editProperty: blocked,
        editAuction: blocked,
        approvePair: blocked,
        requestPropertyChanges: blocked,
        rejectPropertyAndAuction: blocked,
        requestAuctionChanges: blocked,
        rejectAuction: blocked,
      },
      publication: {
        approvalPrerequisitesMet: false,
        blockers: ["APPROVALS_INCOMPLETE"],
      },
      dataIssues: [],
    },
  };
}

beforeEach(() => {
  request.mockReset();
});

describe("paired approval resource boundary", () => {
  it("loads the workspace with one read and keeps UNKNOWN identities explicit", async () => {
    const raw = workspace();
    request.mockResolvedValue(raw);
    const result = await getReviewApprovalWorkspace(caseId);
    expect(result).toBe(raw);
    expect(result.workspace.subjects.property.status).toBe("UNKNOWN");
    expect(result.workspace.subjects.property.id).toBeNull();
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/operations/reviewCases/${caseId}/approval-workspace`,
      { method: "GET" },
    );
  });
  it("does not fill missing reviewed fields from old contributions", async () => {
    const raw = workspace();
    raw.mergedDraft = {};
    raw.contributions = [
      {
        candidateId: pair.candidateVersions[0].candidateId,
        version: 1,
        status: "APPROVED",
        queueDisposition: "RESOLVED",
        effective: {
          auction: {
            sourceAuctionId: "old-unselected-auction",
            bankName: "Old bank",
          },
        },
      },
    ];
    request.mockResolvedValue(raw);
    expect((await getReviewApprovalWorkspace(caseId)).mergedDraft).toEqual({});
  });
  it("preserves retained sign-offs, scoped feedback and document provenance", async () => {
    const raw = workspace();
    raw.workspace.subjects.property = {
      ...raw.workspace.subjects.property,
      ...pair.subjects.property,
      status: "APPROVED",
      approvalRetained: true,
    };
    raw.workspace.documents.auction = [
      {
        checksumSha256: "c".repeat(64),
        documentType: "NOTICE",
        originalFilename: "auction.pdf",
        mimeType: "application/pdf",
        byteSize: "200",
        defaultIsPublic: false,
        sourceOrigin: "SCRAPED",
        sourceLabel: "BAANKNET",
        url: null,
        sourceReferences: [
          {
            subjectScope: "AUCTION",
            sourceAuctionId: "auction-1",
            sourceDocumentId: "document-1",
            sourceUrl: "https://example.invalid/notice.pdf",
          },
        ],
      },
    ];
    raw.approval = {
      cycle: 2,
      submittedForApprovalAt: null,
      items: [],
      feedback: {
        kind: "REQUEST_CHANGES",
        reasonNote: "Check the date",
        decidedByName: "Reviewer",
        decidedAt: null,
        cycle: 2,
        groupName: "Bank",
        subjectKind: "AUCTION",
        affectedSubjects: ["AUCTION"],
      },
    };
    request.mockResolvedValue(raw);
    const result = await getReviewApprovalWorkspace(caseId);
    expect(result).toBe(raw);
    expect(result.workspace.subjects.auction.status).toBe("UNKNOWN");
    expect(result.workspace.documents.property).toEqual([]);
    expect(result.workspace.documents.unassigned).toEqual([]);
    expect(result.approval?.feedback?.affectedSubjects).toEqual(["AUCTION"]);
  });
  it.each([
    null,
    {},
    { reviewCase: { id: caseId } },
    { reviewCase: { id: caseId }, workspace: {} },
    { reviewCase: { id: "different-case" }, workspace: {} },
  ])(
    "refuses a missing or mismatched workspace without legacy fallback",
    async (raw) => {
      request.mockResolvedValue(raw);
      await expect(getReviewApprovalWorkspace(caseId)).rejects.toMatchObject({
        code: "APPROVAL_WORKSPACE_UNAVAILABLE",
      });
      expect(request).toHaveBeenCalledTimes(1);
    },
  );
  it("sends one final paired approval with the exact reviewed versions", async () => {
    request.mockResolvedValue(workspace());
    await approveReviewPair(caseId, pair);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/operations/reviewCases/${caseId}/approval-workspace/approve`,
      { method: "POST", body: pair },
    );
  });
  it.each(["PROPERTY", "AUCTION"] as const)(
    "saves only %s without approving or changing the round",
    async (subjectKind) => {
      const subject =
        pair.subjects[subjectKind === "PROPERTY" ? "property" : "auction"];
      const base = {
        version: pair.version,
        cycle: pair.cycle,
        candidateId: pair.candidateVersions[0].candidateId,
        candidateVersion: pair.candidateVersions[0].version,
        subjectId: subject.id,
        subjectRevision: subject.revision,
        reasonCode: "DATA_FIX" as const,
      };
      const body =
        subjectKind === "PROPERTY"
          ? {
              ...base,
              subjectKind,
              corrections: { property: { title: "Corrected title" } },
            }
          : {
              ...base,
              subjectKind,
              corrections: { auction: { bankName: "Corrected bank" } },
            };
      request.mockResolvedValue(workspace());
      await saveReviewApprovalDraft(caseId, body);
      expect(request).toHaveBeenCalledExactlyOnceWith(
        `/api/v1/operations/reviewCases/${caseId}/approval-workspace/draft`,
        { method: "PATCH", body },
      );
    },
  );
  it("submits an initial round with explicit absent identities and cycle zero", async () => {
    const body = {
      version: 1,
      cycle: 0,
      candidateVersions: pair.candidateVersions,
      subjects: {
        property: { id: null, revision: null, contentHash: null },
        auction: { id: null, revision: null, contentHash: null },
      },
    };
    request.mockResolvedValue(workspace());
    await submitReviewApprovalPair(caseId, body);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/operations/reviewCases/${caseId}/approval-workspace/submit`,
      { method: "POST", body },
    );
  });
  it.each([
    ["PROPERTY", "REQUEST_CHANGES"],
    ["AUCTION", "REQUEST_CHANGES"],
    ["PROPERTY", "REJECT"],
    ["AUCTION", "REJECT"],
  ] as const)(
    "sends scoped %s %s as one decision",
    async (subjectKind, decision) => {
      const body = {
        ...pair,
        subjectKind,
        decision,
        reasonNote: "Please check these details",
      };
      request.mockResolvedValue(workspace());
      await decideReviewSubject(caseId, body);
      expect(request).toHaveBeenCalledExactlyOnceWith(
        `/api/v1/operations/reviewCases/${caseId}/approval-workspace/subject-decisions`,
        { method: "POST", body },
      );
    },
  );
  it("encodes the case ID as a single URL segment", async () => {
    const raw = workspace();
    raw.reviewCase.id = "case/with?characters";
    request.mockResolvedValue(raw);
    await getReviewApprovalWorkspace(raw.reviewCase.id);
    expect(request.mock.calls[0][0]).toContain(
      "case%2Fwith%3Fcharacters/approval-workspace",
    );
  });
  it.each([401, 403, 404, 409, 422, 500, 503])(
    "preserves API %s and does not retry through legacy endpoints",
    async (status) => {
      const error = new ApiError({
        status,
        code: "BACKEND_ERROR",
        message: "Backend message",
        requestId: "request-123",
        retryable: status === 503,
      });
      request.mockRejectedValue(error);
      await expect(approveReviewPair(caseId, pair)).rejects.toBe(error);
      expect(request).toHaveBeenCalledTimes(1);
    },
  );
});
