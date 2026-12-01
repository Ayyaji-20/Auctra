import type {
  ReviewCaseApprovalWorkspace,
  ReviewWorkspaceSaveBody,
} from "@/lib/api/types/approval";
import {
  correctionsFromDraft,
  type ReviewDraftValues,
} from "@/features/review/lib/draft";

export type ApprovalWizardStep = "property" | "auction";

export function scopedDraftBody(
  detail: ReviewCaseApprovalWorkspace,
  step: ApprovalWizardStep,
  values: ReviewDraftValues,
  original: ReviewDraftValues,
): ReviewWorkspaceSaveBody {
  const candidate = primaryWorkspaceCandidate(detail);
  if (!candidate)
    throw new Error(
      "Reload this page before editing.",
    );
  const subject = detail.workspace.subjects[step];
  if ((subject.id === null) !== (subject.revision === null))
    throw new Error(
      "Reload this page before editing.",
    );
  const reference =
    subject.id !== null && subject.revision !== null
      ? { subjectId: subject.id, subjectRevision: subject.revision }
      : { subjectId: null, subjectRevision: null };
  const corrections = correctionsFromDraft(values, original);
  const common = {
    version: detail.workspace.caseVersion,
    cycle: detail.workspace.cycle,
    candidateId: candidate.candidateId,
    candidateVersion: candidate.version,
    ...reference,
    reasonCode: "DATA_FIX" as const,
  };
  return step === "property"
    ? {
        ...common,
        subjectKind: "PROPERTY",
        corrections: { property: corrections.property },
      }
    : {
        ...common,
        subjectKind: "AUCTION",
        corrections: { auction: corrections.auction },
      };
}

export function primaryWorkspaceCandidate(detail: ReviewCaseApprovalWorkspace) {
  const versions = detail.workspace.candidateVersions;
  if (versions.length <= 1) return versions[0];
  const contributions = (detail.contributions ?? []).filter(
    (item) =>
      item.queueDisposition === "QUEUE" &&
      versions.some((version) => version.candidateId === item.candidateId),
  );
  if (
    contributions.length !== versions.length ||
    contributions.some(
      (item) => !Number.isFinite(Date.parse(item.observedAt ?? "")),
    )
  )
    throw new Error(
      "Reload this case: primary observation metadata is incomplete.",
    );
  const latest = contributions.reduce((best, item) => {
    const difference =
      Date.parse(item.observedAt!) - Date.parse(best.observedAt!);
    return difference > 0 ||
      (difference === 0 && item.candidateId > best.candidateId)
      ? item
      : best;
  });
  return versions.find((item) => item.candidateId === latest.candidateId);
}
