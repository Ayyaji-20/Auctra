"use client";

import { AuctionDetailHeader } from "@/features/auctions/components/AuctionDetailHeader";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import type { AuctionDetailModel } from "@/features/record-detail/lib/auction-detail-model";

import type { RecordNavigation as Navigation } from "@/lib/navigation/record-navigation";

type AuctionCaseHeaderProps = {
  model: AuctionDetailModel;
  backHref: string;
  queueNav?: Navigation | null;
};

/** Auction case header — Edit only, no Actions menu. */
export function AuctionCaseHeader({
  model,
  backHref,
  queueNav,
}: AuctionCaseHeaderProps) {
  const {
    editMode,
    waitingOnGroup,
    canDecide,
    canSubmit,
    canSave,
    pending,
    enterEditMode,
    cancelEdit,
  } = useReviewDraft();
  const showEdit = canDecide || canSubmit || canSave;

  return (
    <AuctionDetailHeader
      model={model}
      backHref={backHref}
      queueNav={queueNav}
      editMode={editMode}
      onEdit={enterEditMode}
      onCancelEdit={cancelEdit}
      editDisabled={
        !showEdit || pending !== null || Boolean(waitingOnGroup && !canDecide)
      }
    />
  );
}
