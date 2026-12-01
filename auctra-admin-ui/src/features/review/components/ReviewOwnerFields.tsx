"use client";

import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import {
  ReviewFieldRow,
  ReviewSelectInput,
  ReviewTextInput,
} from "@/features/review/components/ReviewFormFields";

/** Owner section of the review record form. */
export function ReviewOwnerFields() {
  const { referenceData } = useReviewDraft();
  const ownershipOptions = referenceData.ownershipTypes;

  return (
    <section className="rounded-xl border border-ink-200 bg-white p-4 sm:p-5">
      <h3 className="text-sm font-semibold text-ink-800">Owner details</h3>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <ReviewFieldRow columns={2}>
          <ReviewSelectInput
            label="Ownership type"
            name="ownershipType"
            labeledOptions={ownershipOptions}
            preserveUnknown
          />
          <ReviewTextInput label="Ownership of property" name="ownershipOfProperty" />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewTextInput label="Owner name" name="ownerName" multiline />
          <ReviewTextInput label="Borrower name" name="borrowerName" multiline />
        </ReviewFieldRow>
        <ReviewTextInput label="Borrower address" name="borrowerAddress" wide multiline />
      </div>
    </section>
  );
}
