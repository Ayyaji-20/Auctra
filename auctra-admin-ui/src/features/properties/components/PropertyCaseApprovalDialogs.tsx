"use client";

import { RejectDialog } from "@/features/review/components/RejectDialog";
import { RequestChangesDialog } from "@/features/review/components/RequestChangesDialog";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import { rejectReasonOptions } from "@/lib/reference-data";

type PropertyCaseApprovalDialogsProps = {
  rejectOpen: boolean;
  onRejectOpenChange: (open: boolean) => void;
  requestOpen: boolean;
  onRequestOpenChange: (open: boolean) => void;
};

/** Hidden approval dialogs — triggers live in the Actions menu only. */
export function PropertyCaseApprovalDialogs({
  rejectOpen,
  onRejectOpenChange,
  requestOpen,
  onRequestOpenChange,
}: PropertyCaseApprovalDialogsProps) {
  const {
    reviewCaseId,
    recordCode,
    caseVersion,
    groupId,
    rejectExitHref,
    exitHref,
    referenceData,
  } = useReviewDraft();

  return (
    <>
      <RejectDialog
        reviewCaseId={reviewCaseId}
        recordCode={recordCode}
        version={caseVersion}
        groupId={groupId}
        exitHref={rejectExitHref}
        open={rejectOpen}
        onOpenChange={onRejectOpenChange}
        showTrigger={false}
        reasonOptions={rejectReasonOptions(referenceData)}
      />
      <RequestChangesDialog
        reviewCaseId={reviewCaseId}
        recordCode={recordCode}
        version={caseVersion}
        groupId={groupId}
        exitHref={exitHref}
        open={requestOpen}
        onOpenChange={onRequestOpenChange}
        showTrigger={false}
      />
    </>
  );
}
