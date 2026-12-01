"use client";

import {
  createContext,
  useContext,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import {
  approveReviewCaseAction,
  hideCandidateDocumentAction,
  saveCandidateDraftAction,
  submitReviewCaseWithDraftAction,
} from "@/features/review/actions";
import { SaveOverlay } from "@/components/shared/SaveOverlay";
import { StaleDraftNotice } from "@/features/review/components/StaleDraftNotice";
import { keepMyEdits, rebaseDraft } from "@/features/review/lib/draft-rebase";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import type { AccessGroup } from "@/lib/api/types/session";
import { decisionGroupId } from "@/features/review/lib/decision-group";
import type { OperationsReferenceData } from "@/lib/reference-data";
import {
  draftFromDetail,
  missingRequiredFields,
  primaryContribution,
  type ReviewDraftValues,
} from "@/features/review/lib/draft";
import {
  workspaceExitHref,
  type ReviewWorkspaceFrom,
} from "@/features/review/lib/approval-workspace";
import { reviewDraftAccess } from "@/features/review/lib/draft-access";
import {
  extractFieldConflicts,
  type FieldConflictHint,
} from "@/features/review/lib/field-conflicts";
import {
  countBlockingIssues,
  recordCodeFromSubjectKey,
} from "@/features/review/lib/format";
import { STALE_RELOADED, friendlyNotice } from "@/lib/ui/friendly-notice";
import { useToastStore } from "@/stores/toast-store";
import {
  hideSavingOverlay,
  navigateUnderOverlay,
  showSavingOverlay,
} from "@/stores/ui-store";
import { useQueueBadges } from "@/hooks/useQueueBadges";


export type ReviewDraftContextValue = {
  values: ReviewDraftValues;
  originalValues: ReviewDraftValues;
  setValue: (key: keyof ReviewDraftValues, value: string) => void;
  disabled: boolean;
  message: string | null;
  pending: string | null;
  mediaBusy: string | null;
  setMediaBusy?: (key: string | null) => void;
  blockingCount: number;
  missingRequired: Partial<Record<keyof ReviewDraftValues, string>>;
  reviewCaseId: string;
  recordCode: string;
  caseVersion: number;
  groupId?: string;
  candidateId: string | null;
  candidateVersion: number;
  setCandidateVersion: (version: number) => void;
  refresh: () => void | Promise<void>;
  lastSavedAt: string | null;
  referenceData: OperationsReferenceData;
  canSave: boolean;
  canEnterEdit: boolean;
  canSubmit: boolean;
  canDecide: boolean;
  approvalWorkspace: boolean;
  editMode: boolean;
  waitingOnGroup: string | null;
  pendingStepName: string | null;
  exitHref: string;
  rejectExitHref: string;
  enterEditMode: () => void;
  cancelEdit: () => void;
  save: () => Promise<void>;
  submit: () => Promise<void>;
  approve: () => Promise<void>;
  hideDocument: (checksumSha256: string) => Promise<void>;
  superAdmin: boolean;
  caseStatus: string;
  /** Subjects sent back for changes; empty means both are editable. */
  returnedSubjects: Array<"PROPERTY" | "AUCTION">;
  fieldConflicts?: Partial<Record<keyof ReviewDraftValues, FieldConflictHint>>;
};

export const DraftContext = createContext<ReviewDraftContextValue | null>(null);

/** Reads the review draft context from ReviewDraftProvider. */
export function useReviewDraft() {
  const value = useContext(DraftContext);
  if (!value) {
    throw new Error(
      "Review draft fields must render inside ReviewDraftProvider",
    );
  }
  return value;
}

/** Holds the editable candidate draft for the review record. */
export function ReviewDraftProvider({
  detail,
  permissions = [],
  groups = [],
  referenceData,
  workspaceFrom = "review",
  workspaceTab,
  nextHref,
  returnTo,
  scopedEditor,
  children,
}: {
  detail: ReviewCaseDetail;
  permissions?: string[];
  groups?: AccessGroup[];
  referenceData: OperationsReferenceData;
  workspaceFrom?: ReviewWorkspaceFrom;
  workspaceTab?: string;
  nextHref?: string | null;
  returnTo?: string;
  scopedEditor?: {
    eligible: boolean;
    refresh?: () => Promise<void>;
    save: (
      values: ReviewDraftValues,
      original: ReviewDraftValues,
    ) => Promise<void>;
  };
  children: ReactNode;
}) {
  const router = useRouter();
  const { refreshBadges } = useQueueBadges();
  const pushToast = useToastStore((state) => state.push);
  const candidate = primaryContribution(detail.contributions);
  const fieldConflicts = extractFieldConflicts(detail.conflicts);
  const {
    groupIds,
    superAdmin,
    pendingStep,
    waitingOnGroup,
    approvalWorkspace,
    mayEditFields,
    canSubmit,
    canDecide,
  } = reviewDraftAccess({
    detail,
    hasCandidate: candidate != null,
    permissions,
    groups,
    workspaceFrom,
    scopedEditor,
  });
  const exitHref = returnTo ?? workspaceExitHref(workspaceFrom, workspaceTab);
  const rejectExitHref = nextHref || exitHref;
  const groupId = decisionGroupId(detail.approval?.items, groupIds);
  // Closed cases (rejected, approved) and users who can't edit open read-only.
  const [editRequested, setEditMode] = useState(
    !approvalWorkspace && mayEditFields,
  );
  const editMode = editRequested && mayEditFields;
  const fieldsEditable = mayEditFields && (!approvalWorkspace || editMode);
  const recordCode =
    detail.reviewCase.reviewReference ??
    recordCodeFromSubjectKey(detail.reviewCase.reviewSubjectKey);
  const [originalValues] = useState(() => draftFromDetail(detail));
  const [values, setValues] = useState(originalValues);
  const [candidateVersion, setCandidateVersion] = useState(
    candidate?.version ?? 0,
  );
  const [caseVersion, setCaseVersion] = useState(detail.reviewCase.version);
  // Edits are diffed against the draft they were made on, never a newer one.
  const [baseValues, setBaseValues] = useState(originalValues);
  const [staleDraft, setStaleDraft] = useState<{
    next: ReviewDraftValues;
    caseVersion: number;
    candidateVersion: number;
    overlap: Array<keyof ReviewDraftValues>;
  } | null>(null);
  const [seen, setSeen] = useState({ detail, editMode });
  if (seen.detail !== detail || seen.editMode !== editMode) {
    setSeen({ detail, editMode });
    const next = draftFromDetail(detail);
    const rebase = editMode
      ? rebaseDraft(baseValues, values, next)
      : ({ kind: "adopt", values: next } as const);
    if (rebase.kind === "conflict") {
      setStaleDraft({
        next,
        caseVersion: detail.reviewCase.version,
        candidateVersion: candidate?.version ?? 0,
        overlap: rebase.overlap,
      });
    } else {
      if (rebase.kind === "adopt") {
        setValues(next);
        setBaseValues(next);
      }
      setCaseVersion(detail.reviewCase.version);
      setCandidateVersion(candidate?.version ?? 0);
      setStaleDraft(null);
    }
  }
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [mediaBusy, setMediaBusy] = useState<string | null>(null);
  const [saveOverlay, setSaveOverlay] = useState<"idle" | "saving" | "saved">(
    "idle",
  );
  const [overlayPendingLabel, setOverlayPendingLabel] = useState("Saving…");
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  // One spinner for the hop to the next record. The route loader stays hidden
  // while this overlay is up, so "Loading record…" does not stack on it.
  function continueWithOverlay(href: string | null) {
    if (!href) {
      hideSavingOverlay();
      router.refresh();
      return;
    }
    const goingToNext = Boolean(nextHref) && href === nextHref;
    navigateUnderOverlay(
      router.push,
      href,
      goingToNext ? "Moving to the next property…" : undefined,
    );
  }
  /** Shows the failure; a version conflict also reloads the listing so a retry uses fresh data. */
  function reportFailure(message: string, stale?: boolean) {
    pushToast(stale ? STALE_RELOADED : message, "error");
    if (stale) router.refresh();
  }
  const missingRequired = missingRequiredFields(values);
  const blockingCount = countBlockingIssues(
    detail.validationErrors,
    Object.keys(missingRequired),
  );

  function resolveStaleDraft(keepMine: boolean) {
    if (!staleDraft) return;
    setValues(
      keepMine ? keepMyEdits(baseValues, values, staleDraft.next) : staleDraft.next,
    );
    setBaseValues(staleDraft.next);
    setCaseVersion(staleDraft.caseVersion);
    setCandidateVersion(staleDraft.candidateVersion);
    setStaleDraft(null);
  }

  function blockedByStaleDraft() {
    if (staleDraft) {
      pushToast("This listing changed. Choose which version to keep first.", "error");
    }
    return staleDraft !== null;
  }

  function enterEditMode() {
    if (mayEditFields) {
      setEditMode(true);
    }
  }

  function cancelEdit() {
    const next = draftFromDetail(detail);
    setValues(next);
    setBaseValues(next);
    setStaleDraft(null);
    setEditMode(false);
    setMessage(null);
  }

  async function hideDocument(checksumSha256: string) {
    if (!candidate || !fieldsEditable || mediaBusy !== null) {
      return;
    }
    if (blockedByStaleDraft()) return;
    setMediaBusy(checksumSha256);
    setMessage(null);
    try {
      const result = await hideCandidateDocumentAction({
        reviewCaseId: detail.reviewCase.id,
        candidateId: candidate.candidateId,
        checksumSha256,
        version: candidateVersion,
      });
      if (result.ok && result.version) {
        setCandidateVersion(result.version);
        if (scopedEditor?.refresh) await scopedEditor.refresh();
        else router.refresh();
        pushToast("File removed.", "success");
      } else {
        reportFailure(result.message, result.stale);
      }
    } catch {
      pushToast(
        "Couldn't refresh the files. Reload the page before making more changes.",
        "error",
      );
      router.refresh();
    } finally {
      setMediaBusy(null);
    }
  }

  function setValue(key: keyof ReviewDraftValues, value: string) {
    setValues((current) => {
      const next = { ...current, [key]: value };
      if (key === "propertyType") {
        const validSubTypes = referenceData.propertySubTypesByType[value] || [];
        if (
          current.subType &&
          !validSubTypes.some((opt) => opt.code === current.subType)
        ) {
          next.subType = "";
        }
      }
      return next;
    });
  }

  async function save() {
    if (blockedByStaleDraft()) return;
    if (scopedEditor) {
      if (!fieldsEditable || pending || mediaBusy !== null) return;
      setPending("save");
      setOverlayPendingLabel("Saving changes…");
      setSaveOverlay("saving");
      setMessage(null);
      try {
        await scopedEditor.save(values, baseValues);
        setBaseValues(values);
        setEditMode(false);
        pushToast("Saved. Existing approvals are unchanged.", "success");
      } catch (error) {
        const text = friendlyNotice(
          error instanceof Error
            ? error.message
            : "Couldn't save these changes.",
        );
        setMessage(text);
        pushToast(text, "error");
      } finally {
        setPending(null);
        setSaveOverlay("idle");
      }
      return;
    }
    if (!candidate) {
      setMessage("There's nothing to save on this listing yet.");
      return;
    }
    setPending("save");
    setOverlayPendingLabel("Saving…");
    setSaveOverlay("saving");
    const saved = values;
    try {
      const result = await saveCandidateDraftAction({
        reviewCaseId: detail.reviewCase.id,
        candidateId: candidate.candidateId,
        version: candidateVersion,
        values: saved,
        originalValues: baseValues,
      });
      if (result.ok && result.version) {
        // The case version comes back with the refresh below.
        setCandidateVersion(result.version);
        setBaseValues(saved);
        setLastSavedAt(new Date().toISOString());
        setSaveOverlay("saved");
        window.setTimeout(() => setSaveOverlay("idle"), 1200);
        pushToast(
          approvalWorkspace ? "Saved. This still needs your approval." : "Saved.",
          "success",
        );
        router.refresh();
      } else {
        setSaveOverlay("idle");
        reportFailure(result.message, result.stale);
      }
    } catch {
      setSaveOverlay("idle");
      reportFailure("Couldn't save these changes. Try again.");
    } finally {
      setPending(null);
    }
  }

  async function submit() {
    if (scopedEditor) return;
    if (blockedByStaleDraft()) return;
    if (!candidate) {
      setMessage("This listing can't be sent for approval yet.");
      return;
    }
    setPending("submit");
    showSavingOverlay("Sending for approval…");
    setMessage(null);
    try {
      const result = await submitReviewCaseWithDraftAction({
        reviewCaseId: detail.reviewCase.id,
        candidateId: candidate.candidateId,
        candidateVersion,
        values,
        originalValues: baseValues,
      });
      if (result.ok) {
        if (result.candidateVersion) {
          setCandidateVersion(result.candidateVersion);
        }
        pushToast("Sent for approval.", "success");
        void refreshBadges();
        continueWithOverlay(nextHref || "/admin/review");
      } else {
        hideSavingOverlay();
        reportFailure(result.message, result.stale);
      }
    } catch {
      hideSavingOverlay();
      reportFailure("Couldn't send this for approval. Try again.");
    } finally {
      setPending(null);
    }
  }

  async function approve() {
    if (scopedEditor) return;
    if (blockedByStaleDraft()) return;
    if (!candidate) {
      setMessage("This listing can't be approved yet.");
      return;
    }
    setPending("approve");
    showSavingOverlay("Approving…");
    setMessage(null);
    try {
      const result = await approveReviewCaseAction({
        reviewCaseId: detail.reviewCase.id,
        candidateId: candidate.candidateId,
        candidateVersion,
        caseVersion,
        values,
        originalValues: baseValues,
        groupId,
      });
      if (result.ok) {
        pushToast("Approved.", "success");
        void refreshBadges();
        continueWithOverlay(nextHref || (approvalWorkspace ? null : exitHref));
      } else {
        hideSavingOverlay();
        reportFailure(result.message, result.stale);
      }
    } catch {
      hideSavingOverlay();
      reportFailure("Couldn't approve this listing. Try again.");
    } finally {
      setPending(null);
    }
  }

  return (
    <DraftContext.Provider
      value={{
        values,
        originalValues,
        setValue,
        disabled:
          !fieldsEditable ||
          pending !== null ||
          mediaBusy !== null ||
          staleDraft !== null,
        message,
        pending,
        mediaBusy,
        setMediaBusy,
        blockingCount,
        missingRequired,
        reviewCaseId: detail.reviewCase.id,
        recordCode,
        caseVersion,
        groupId,
        candidateId: candidate?.candidateId ?? null,
        candidateVersion,
        setCandidateVersion,
        refresh: scopedEditor?.refresh ?? (() => router.refresh()),
        lastSavedAt,
        referenceData,
        canSave: fieldsEditable && mediaBusy === null,
        canEnterEdit: mayEditFields && pending === null,
        canSubmit,
        canDecide,
        approvalWorkspace,
        editMode,
        waitingOnGroup,
        pendingStepName: pendingStep?.name ?? null,
        exitHref,
        rejectExitHref,
        enterEditMode,
        cancelEdit,
        save,
        submit,
        approve,
        hideDocument,
        superAdmin,
        caseStatus: detail.reviewCase.status,
        returnedSubjects: detail.approval?.returnedSubjects ?? [],
        fieldConflicts,
      }}
    >
      <SaveOverlay
        state={saveOverlay}
        pendingLabel={overlayPendingLabel}
        doneLabel="Saved"
      />
      {staleDraft ? (
        <StaleDraftNotice
          overlap={staleDraft.overlap}
          onUseTheirs={() => resolveStaleDraft(false)}
          onKeepMine={() => resolveStaleDraft(true)}
        />
      ) : null}
      {children}
    </DraftContext.Provider>
  );
}
