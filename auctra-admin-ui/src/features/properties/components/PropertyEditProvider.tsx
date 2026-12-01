"use client";

import {
  useState,
  useRef,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { DraftContext, type ReviewDraftContextValue } from "@/features/review/components/ReviewDraftProvider";
import {
  draftFromRecord,
  missingRequiredFields,
  type ReviewDraftValues,
} from "@/features/review/lib/draft";
import type { CataloguePropertyDetail } from "@/lib/api/types/catalogue";
import type { OperationsReferenceData } from "@/lib/reference-data";
import { useToastStore } from "@/stores/toast-store";
import { editUnpublishedPropertyAction } from "@/features/properties/actions";

type PropertyEditProviderProps = {
  property: CataloguePropertyDetail;
  draftRecord: any;
  referenceData: OperationsReferenceData;
  exitHref: string;
  children: ReactNode;
};

export function PropertyEditProvider({
  property,
  draftRecord,
  referenceData,
  exitHref,
  children,
}: PropertyEditProviderProps) {
  const router = useRouter();
  const pushToast = useToastStore((state) => state.push);
  const [pending, setPending] = useState<"save" | null>(null);
  const saveLocked = useRef(false);
  const [values, setValues] = useState<ReviewDraftValues>(
    draftFromRecord(draftRecord)
  );

  const missingRequired = missingRequiredFields(values);

  const setValue = (key: keyof ReviewDraftValues, value: string) => {
    setValues((prev) => {
      const next = { ...prev, [key]: value };
      if (key === "propertyType") {
        const validSubTypes = referenceData.propertySubTypesByType[value] || [];
        if (prev.subType && !validSubTypes.some((opt) => opt.code === prev.subType)) {
          next.subType = "";
        }
      }
      return next;
    });
  };

  const save = async () => {
    if (saveLocked.current) return;
    if (Object.keys(missingRequired).length > 0) {
      pushToast("Fill in the required fields before saving.", "error");
      return;
    }
    saveLocked.current = true;
    setPending("save");
    try {
      const result = await editUnpublishedPropertyAction({
        propertyId: property.propertyId,
        publicId: property.publicId,
        version: property.version,
        values,
        originalValues: draftFromRecord(draftRecord),
      });

      if (!result.ok) {
        pushToast(result.message, "error");
        saveLocked.current = false;
        setPending(null);
        return;
      }

      pushToast(result.message, "success");
      // Navigate away — keep locked so no re-submission during transition.
      router.push(exitHref);
    } catch (error) {
      pushToast("Couldn't save. Try again.", "error");
      saveLocked.current = false;
      setPending(null);
    }
  };

  const dummyAsync = async () => {};

  const contextValue: ReviewDraftContextValue = {
    values,
    originalValues: draftFromRecord(draftRecord),
    setValue,
    disabled: pending !== null,
    message: null,
    pending,
    mediaBusy: null,
    blockingCount: 0,
    missingRequired,
    reviewCaseId: "",
    recordCode: "",
    caseVersion: 0,
    candidateId: null,
    candidateVersion: 0,
    setCandidateVersion: () => {},
    refresh: () => {},
    lastSavedAt: null,
    referenceData,
    canSave: true,
    canEnterEdit: pending === null,
    canSubmit: true,
    canDecide: false,
    approvalWorkspace: false,
    editMode: true,
    waitingOnGroup: null,
    pendingStepName: null,
    exitHref,
    rejectExitHref: exitHref,
    enterEditMode: () => {},
    cancelEdit: () => {
      router.push(exitHref);
    },
    save,
    submit: save, // Reuse save for submit since it's direct edit
    approve: dummyAsync,
    hideDocument: dummyAsync,
    superAdmin: true,
    caseStatus: "OPEN",
    returnedSubjects: [],
    fieldConflicts: {},
  };

  return (
    <DraftContext.Provider value={contextValue}>
      {children}
    </DraftContext.Provider>
  );
}
