"use client";

import {
  isApprovalReturned,
  isSubjectReturned,
} from "@/features/approval/lib/returned-approval";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import {
  CatalogueBackNav,
} from "@/features/catalogue/components/CatalogueBackNav";
import {
  recordHeaderTitle,
} from "@/features/catalogue/lib/property-detail-header";
import { RecordScreenHeader } from "@/components/layout/RecordScreenHeader";
import { RecordScreenLayout } from "@/components/layout/RecordScreenLayout";
import {
  PairedApprovalEditFooter,
} from "@/features/approval/components/PairedApprovalEditFooter";
import {
  AuctionStepFooter,
  PropertyStepFooter,
} from "@/features/approval/components/PairedApprovalStepFooters";
import {
  PairedApprovalStepBar,
} from "@/features/approval/components/PairedApprovalStepBar";
import {
  SubjectDecisionDialog,
} from "@/features/approval/components/WorkspaceDecisions";
import {
  ReviewDraftProvider,
  useReviewDraft,
} from "@/features/review/components/ReviewDraftProvider";
import { nextApprovalHref } from "@/features/approval/next-approval-action";
import {
  navigateUnderOverlay,
  showSavingOverlay,
  useUiStore,
} from "@/stores/ui-store";
import { Button } from "@/components/ui/button";
import {
  saveApprovalSubjectAction,
  refreshApprovalWorkspaceAction,
} from "@/features/approval/actions";
import { useToastStore } from "@/stores/toast-store";
import type {
  ReviewCaseApprovalWorkspace,
  ReviewSubjectKind,
} from "@/lib/api/types/approval";
import type { AccessGroup } from "@/lib/api/types/session";
import { RecordNavigation } from "@/components/shared/RecordNavigation";
import {
  scopedDraftBody,
  type ApprovalWizardStep,
} from "@/features/review/lib/paired-draft";
import type { ReviewDraftValues } from "@/features/review/lib/draft";
import { isSuperAdminGroup } from "@/features/review/lib/approval-workspace";
import type { OperationsReferenceData } from "@/lib/reference-data";
import type {
  RecordNavigation as Navigation,
} from "@/lib/navigation/record-navigation";
import { eligibleGroupId } from "@/features/approval/lib/wizard-media";
import {
  AuctionStepView,
  PropertyStepView,
} from "@/features/approval/components/PairedApprovalStepViews";

type PairedApprovalWizardProps = {
  workspace: ReviewCaseApprovalWorkspace;
  permissions: string[];
  groups: AccessGroup[];
  referenceData: OperationsReferenceData;
  returnTo: string;
  listTab?: string;
  queueNav?: Navigation | null;
};

export function PairedApprovalWizard({
  workspace: initialWorkspace,
  permissions,
  groups,
  referenceData,
  returnTo,
  listTab,
  queueNav,
}: PairedApprovalWizardProps) {
  const router = useRouter();
  const [step, setStep] = useState<ApprovalWizardStep>("property");

  function changeStep(nextStep: ApprovalWizardStep) {
    if (nextStep === step) return;
    setStep(nextStep);
  }

  function returnToQueue() {
    navigateUnderOverlay(router.push, returnTo, "Returning to the queue…");
  }

  const [savedWorkspace, setSavedWorkspace] =
    useState<ReviewCaseApprovalWorkspace | null>(null);
  const workspace =
    savedWorkspace?.reviewCase.id === initialWorkspace.reviewCase.id &&
    savedWorkspace.workspace.caseVersion >=
      initialWorkspace.workspace.caseVersion
      ? savedWorkspace
      : initialWorkspace;

  async function refreshWorkspace() {
    setSavedWorkspace(
      await refreshApprovalWorkspaceAction(workspace.reviewCase.id),
    );
  }

  async function moveToNext() {
    const { reviewOverlay } = useUiStore.getState();
    showSavingOverlay(
      reviewOverlay.state === "saving"
        ? reviewOverlay.pendingLabel
        : "Moving to the next property…",
    );
    let href = returnTo;
    try {
      href = await nextApprovalHref(returnTo, workspace.reviewCase.id);
    } catch {
      // Also used after a reject, so don't name the decision here.
      useToastStore
        .getState()
        .push("Couldn't find the next listing. Returning to the queue.", "info");
    }
    navigateUnderOverlay(router.replace, href, "Moving to the next property…");
  }

  const returned = isApprovalReturned(workspace);
  const groupCodes = groups.map((g) => g.code);
  const groupIds = groups.map((g) => g.id);
  const superAdmin = isSuperAdminGroup(groupCodes);
  const legacyRound =
    workspace.workspace.subjects.property.status === "UNKNOWN" &&
    workspace.workspace.subjects.auction.status === "UNKNOWN";
  const gId = eligibleGroupId(workspace, groupIds, superAdmin);
  const property = workspace.mergedDraft.property;
  const address = property?.address;
  const propertyTitle =
    property?.title?.trim() ||
    workspace.existingCatalogue?.property?.title?.trim() ||
    workspace.reviewCase.reviewReference ||
    "Property review";
  const metadata = [
    workspace.reviewCase.reviewReference,
    workspace.mergedDraft.auction?.bankName,
    [address?.city, address?.state].filter(Boolean).join(", "),
  ]
    .filter(Boolean)
    .join(" · ");

  // Subject decision dialog state
  const [subjectDecisionDialog, setSubjectDecisionDialog] = useState<{
    kind: ReviewSubjectKind;
    decision: "REQUEST_CHANGES" | "REJECT";
  } | null>(null);

  // Scoped editors for property & auction
  const propertyScopedEditor = {
    refresh: refreshWorkspace,
    eligible:
      !isSubjectReturned(workspace, "PROPERTY") &&
      workspace.workspace.actions.editProperty.eligible,
    save: async (values: ReviewDraftValues, original: ReviewDraftValues) => {
      const body = scopedDraftBody(workspace, "property", values, original);
      const result = await saveApprovalSubjectAction(
        workspace.reviewCase.id,
        body,
      );
      if (!result.ok) {
        throw new Error(result.message);
      }
      setSavedWorkspace(result.detail);
    },
  };

  const auctionScopedEditor = {
    refresh: refreshWorkspace,
    eligible:
      !isSubjectReturned(workspace, "AUCTION") &&
      workspace.workspace.actions.editAuction.eligible,
    save: async (values: ReviewDraftValues, original: ReviewDraftValues) => {
      const body = scopedDraftBody(workspace, "auction", values, original);
      const result = await saveApprovalSubjectAction(
        workspace.reviewCase.id,
        body,
      );
      if (!result.ok) {
        throw new Error(result.message);
      }
      setSavedWorkspace(result.detail);
    },
  };

  const catalogueLabel =
    returnTo.split("?")[0] === "/admin/auctions" ? "Auctions" : "Properties";

  return (
    <ReviewDraftProvider
      key={`${workspace.reviewCase.id}:${step}`}
      detail={workspace}
      permissions={permissions}
      groups={groups}
      referenceData={referenceData}
      workspaceFrom={step === "property" ? "properties" : "auctions"}
      workspaceTab={listTab}
      returnTo={returnTo}
      scopedEditor={
        step === "property" ? propertyScopedEditor : auctionScopedEditor
      }
    >
      <RecordScreenLayout
        footer={
          <>
            <PairedApprovalEditFooter
              step={step}
              onCancel={(cancel) => cancel()}
            />
            {step === "property" ? (
              <PropertyStepFooter
                workspace={workspace}
                onContinue={() => changeStep("auction")}
                onExit={returnToQueue}
                onRequestChanges={() =>
                  setSubjectDecisionDialog({
                    kind: "PROPERTY",
                    decision: "REQUEST_CHANGES",
                  })
                }
                onReject={() =>
                  setSubjectDecisionDialog({
                    kind: "PROPERTY",
                    decision: "REJECT",
                  })
                }
              />
            ) : (
              <AuctionStepFooter
                workspace={workspace}
                superAdmin={superAdmin}
                eligibleGId={gId}
                onComplete={moveToNext}
                onBack={() => changeStep("property")}
                onRequestChanges={() =>
                  setSubjectDecisionDialog({
                    kind: "AUCTION",
                    decision: "REQUEST_CHANGES",
                  })
                }
                onReject={() =>
                  setSubjectDecisionDialog({
                    kind: "AUCTION",
                    decision: "REJECT",
                  })
                }
              />
            )}
          </>
        }
        header={
          <RecordScreenHeader
            leading={
              <CatalogueBackNav
                href={returnTo}
                label={catalogueLabel}
                current={workspace.reviewCase.reviewReference ?? "Review case"}
              />
            }
            trailing={
              queueNav ? <RecordNavigation navigation={queueNav} /> : null
            }
          />
        }
      >
        <div className="w-full bg-ink-50 px-3 py-4 sm:px-6 sm:py-6 lg:px-8">
          <div className="mx-auto w-full max-w-[1360px]">
            <div className="w-full min-w-0 rounded-2xl border border-ink-300 bg-white p-4 shadow-xs sm:p-6 lg:p-8">
              <WizardStepBar step={step} onStepChange={changeStep} />
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <h1 className={`${recordHeaderTitle} [overflow-wrap:anywhere]`}>
                    {propertyTitle}
                  </h1>
                  <p className="mt-2 text-sm [overflow-wrap:anywhere] text-ink-500">
                    {metadata}
                  </p>
                </div>
                <WizardEditButton />
              </div>
              <div className="mt-5 sm:mt-6">
                {legacyRound && !returned ? (
                  <div className="mb-5 rounded-lg border border-warning-200 bg-warning-50 p-4 text-sm text-ink-700">
                    <p>
                      This older approval round needs to be returned to data
                      entry and resubmitted for paired review.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      className="mt-3"
                      disabled={
                        !workspace.workspace.signoffs.eligibleGroupIds.length
                      }
                      onClick={() =>
                        setSubjectDecisionDialog({
                          kind: "PROPERTY",
                          decision: "REQUEST_CHANGES",
                        })
                      }
                    >
                      Request resubmission
                    </Button>
                  </div>
                ) : null}
                {step === "property" ? (
                  <PropertyStepView workspace={workspace} />
                ) : (
                  <AuctionStepView workspace={workspace} />
                )}
              </div>
            </div>
          </div>
        </div>
        {subjectDecisionDialog && (
          <SubjectDecisionDialog
            workspace={workspace}
            eligibleGroupId={
              legacyRound
                ? (gId ?? workspace.workspace.signoffs.eligibleGroupIds[0])
                : gId
            }
            onExit={() => {
              if (subjectDecisionDialog?.decision === "REJECT") {
                void moveToNext();
                return;
              }
              // REQUEST_CHANGES: stay here. Keep the one spinner until the refresh lands.
              useUiStore.getState().showReviewOverlay({
                state: "saving",
                holdUntilPath: window.location.pathname,
              });
              setSubjectDecisionDialog(null);
              // router.refresh() below still reloads the page if this fails.
              refreshWorkspace().catch(() => undefined);
              router.refresh();
            }}
            subjectKind={subjectDecisionDialog.kind}
            legacy={legacyRound}
            decision={subjectDecisionDialog.decision}
            open
            onOpenChange={(v) => {
              if (!v) setSubjectDecisionDialog(null);
            }}
          />
        )}
      </RecordScreenLayout>
    </ReviewDraftProvider>
  );
}

function WizardStepBar({
  step,
  onStepChange,
}: {
  step: ApprovalWizardStep;
  onStepChange: (step: ApprovalWizardStep) => void;
}) {
  const { editMode, pending } = useReviewDraft();
  if (editMode) return null;
  return (
    <div className="mb-5 overflow-x-auto border-b border-ink-200 pb-4 sm:mb-6 sm:pb-5">
      <PairedApprovalStepBar
        step={step}
        onStepChange={onStepChange}
        disabled={pending !== null}
      />
    </div>
  );
}

function WizardEditButton() {
  const { editMode, canEnterEdit, enterEditMode, pending } = useReviewDraft();
  if (editMode || !canEnterEdit) return null;
  return (
    <div className="flex w-full shrink-0 items-center justify-end sm:mt-0 sm:w-auto">
      <button
        type="button"
        disabled={pending !== null}
        onClick={enterEditMode}
        className="inline-flex h-9 items-center gap-1.5 rounded-full border border-ink-300 bg-white px-3 text-sm font-medium text-ink-700 shadow-sm hover:bg-ink-50 hover:text-ink-800 disabled:opacity-50 sm:px-4"
      >
        <Pencil className="size-4" />
        Edit
      </button>
    </div>
  );
}
