import type {
  ReviewCaseApprovalWorkspace,
  ReviewedSubjectReference,
  ReviewPairApprovalBody,
  ReviewPairSubmitBody,
  ReviewWorkspaceSubject,
} from "@/lib/api/types/approval";

export function formatApproverGroupName(name: string): string {
  if (name === "Bank") return "Bank Admin";
  if (name === "Finance") return "Finance Admin";
  if (name === "Legal") return "Legal Admin";
  return name;
}

export function reviewedReference(
  subject: ReviewWorkspaceSubject,
): ReviewedSubjectReference {
  if (!subject.id || !subject.revision || !subject.contentHash)
    throw new Error(
      "This listing isn't ready to approve yet. Send it back so it can be submitted again.",
    );
  return {
    id: subject.id,
    revision: subject.revision,
    contentHash: subject.contentHash,
  };
}

export function pairDecisionBody(
  detail: ReviewCaseApprovalWorkspace,
  groupId?: string,
): ReviewPairApprovalBody {
  return {
    version: detail.workspace.caseVersion,
    cycle: detail.workspace.cycle,
    candidateVersions: detail.workspace.candidateVersions.map((item) => ({
      ...item,
    })),
    subjects: {
      property: reviewedReference(detail.workspace.subjects.property),
      auction: reviewedReference(detail.workspace.subjects.auction),
    },
    ...(groupId ? { groupId } : {}),
  };
}

export function pairSubmissionBody(
  detail: ReviewCaseApprovalWorkspace,
  reasonNote?: string,
): ReviewPairSubmitBody {
  const previous = (subject: ReviewWorkspaceSubject) => {
    if (
      subject.id === null &&
      subject.revision === null &&
      subject.contentHash === null
    )
      return { id: null, revision: null, contentHash: null };
    return reviewedReference(subject);
  };
  return {
    version: detail.workspace.caseVersion,
    cycle: detail.workspace.cycle,
    candidateVersions: detail.workspace.candidateVersions.map((item) => ({
      ...item,
    })),
    subjects: {
      property: previous(detail.workspace.subjects.property),
      auction: previous(detail.workspace.subjects.auction),
    },
    ...(reasonNote ? { reasonNote } : {}),
  };
}
