"use client";

import type { ReactNode } from "react";
import { ReviewAuctionFields } from "@/features/review/components/ReviewAuctionFields";
import {
  DraftContext,
  useReviewDraft,
} from "@/features/review/components/ReviewDraftProvider";
import { ReviewOwnerFields } from "@/features/review/components/ReviewOwnerFields";
import { ReviewPropertyFields } from "@/features/review/components/ReviewPropertyFields";

/** Read-only copy of a section whose subject was not sent back. */
function LockedSection({
  locked,
  label,
  children,
}: {
  locked: boolean;
  label: string;
  children: ReactNode;
}) {
  const draft = useReviewDraft();
  if (!locked) return <>{children}</>;
  return (
    <DraftContext.Provider
      value={{ ...draft, disabled: true, canSave: draft.canSave }}
    >
      <p className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-xs text-ink-500">
        {label} was not sent back, so it can&apos;t be edited here.
      </p>
      <div className="pointer-events-none flex select-none flex-col gap-4 opacity-70">
        {children}
      </div>
    </DraftContext.Provider>
  );
}

/**
 * Editable property, owner, and auction fields from the ingestion record schema.
 * After a subject is sent back, only that subject's fields stay editable.
 * A single returned subject leads so the correction is the first section.
 * Both subjects, or neither, stay property then auction.
 */
export function ReviewRecordFields() {
  const { returnedSubjects } = useReviewDraft();
  const scoped = returnedSubjects.length > 0;
  const propertyLocked = scoped && !returnedSubjects.includes("PROPERTY");
  const auctionLocked = scoped && !returnedSubjects.includes("AUCTION");
  const auctionFirst = propertyLocked && !auctionLocked;

  const property = (
    <LockedSection locked={propertyLocked} label="The property">
      <ReviewPropertyFields includeOwnerDetails={false} />
      <ReviewOwnerFields />
    </LockedSection>
  );
  const auction = (
    <LockedSection locked={auctionLocked} label="The auction">
      <ReviewAuctionFields />
    </LockedSection>
  );

  return auctionFirst ? (
    <>
      {auction}
      {property}
    </>
  ) : (
    <>
      {property}
      {auction}
    </>
  );
}
