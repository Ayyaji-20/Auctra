import { reviewCaseDetailFixtures } from "./review-case-fixtures";
import type { ReviewCaseApprovalWorkspace } from "@/lib/api/types/approval";

export function approvalWorkspace(): ReviewCaseApprovalWorkspace {
  const detail = structuredClone(Object.values(reviewCaseDetailFixtures)[0]);
  const eligible = { eligible: true, blockers: [] };
  return {
    ...detail,
    reviewCase: {
      ...detail.reviewCase,
      version: 10,
      status: "OPEN",
      awaitingPublish: false,
    },
    contributions: [
      {
        candidateId: "old-candidate",
        version: 4,
        status: "DRAFT",
        queueDisposition: "QUEUE",
        observedAt: "2026-10-20T10:00:00Z",
      },
      {
        candidateId: "new-candidate",
        version: 7,
        status: "DRAFT",
        queueDisposition: "QUEUE",
        observedAt: "2026-10-21T10:00:00Z",
      },
    ],
    documents: [],
    images: [],
    approval: {
      cycle: 1,
      submittedForApprovalAt: "2026-10-21T10:00:00Z",
      approvalInProgress: true,
      items: [],
    },
    workspace: {
      caseVersion: 10,
      cycle: 1,
      candidateVersions: [
        { candidateId: "old-candidate", version: 4 },
        { candidateId: "new-candidate", version: 7 },
      ],
      subjects: {
        property: {
          kind: "PROPERTY",
          id: "property-subject",
          revision: 2,
          contentHash: "a".repeat(64),
          subjectKey: "source-property",
          status: "PENDING",
          snapshotData: null,
          matchesCurrentDraft: true,
          approvalRetained: false,
        },
        auction: {
          kind: "AUCTION",
          id: "auction-subject",
          revision: 3,
          contentHash: "b".repeat(64),
          subjectKey: "source-auction",
          status: "PENDING",
          snapshotData: null,
          matchesCurrentDraft: true,
          approvalRetained: false,
        },
      },
      documents: { property: [], auction: [], unassigned: [] },
      signoffs: {
        current: [],
        completed: 0,
        total: 0,
        eligibleGroupIds: ["legal-group"],
      },
      actions: {
        edit: eligible,
        editProperty: eligible,
        editAuction: eligible,
        approvePair: eligible,
        requestPropertyChanges: eligible,
        rejectPropertyAndAuction: eligible,
        requestAuctionChanges: eligible,
        rejectAuction: eligible,
      },
      publication: {
        approvalPrerequisitesMet: false,
        blockers: ["APPROVALS_INCOMPLETE"],
      },
      dataIssues: [],
    },
  };
}
