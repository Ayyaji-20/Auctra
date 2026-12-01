"use client";

import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import {
  ReviewDateTimeInput,
  ReviewFieldRow,
  ReviewMoneyInputs,
  ReviewSelectInput,
  ReviewTextInput,
} from "@/features/review/components/ReviewFormFields";
import { MATERIALIZATION_REQUIRED } from "@/features/review/lib/draft";

/** Auction section of the review record form. */
export function ReviewAuctionFields() {
  const { referenceData } = useReviewDraft();
  const auctionStatusOptions = referenceData.auctionStatuses.filter(
    (option) => option.code !== "DRAFT",
  );

  return (
    <section className="rounded-xl border border-ink-200 bg-white p-4 sm:p-5">
      <h3 className="text-sm font-semibold text-ink-800">Auction details</h3>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <ReviewFieldRow columns={2}>
          <ReviewTextInput label="Bank" name="bankName" />
          <ReviewTextInput label="Branch" name="bankBranch" />
        </ReviewFieldRow>
        <ReviewTextInput label="Bank address" name="bankAddress" wide />
        <ReviewTextInput label="Branch IFSC" name="branchIfsc" />
        <ReviewFieldRow columns={2}>
          <ReviewDateTimeInput
            label="Auction starts"
            name="auctionStartsAt"
            required={MATERIALIZATION_REQUIRED.auctionStartsAt}
          />
          <ReviewDateTimeInput label="Auction ends" name="auctionEndsAt" />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewDateTimeInput label="EMD starts" name="emdStartsAt" />
          <ReviewDateTimeInput label="EMD deadline" name="emdDeadlineAt" />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewDateTimeInput label="Inspection starts" name="inspectionAt" />
          <ReviewDateTimeInput
            label="Inspection ends"
            name="inspectionEndsAt"
          />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewMoneyInputs
            label="Reserve price"
            amountName="reserveAmount"
            currencyName="reserveCurrency"
            required={MATERIALIZATION_REQUIRED.reservePrice}
          />
          <ReviewMoneyInputs
            label="EMD amount"
            amountName="emdAmount"
            currencyName="emdCurrency"
          />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewSelectInput
            label="Auction status"
            name="auctionStatus"
            labeledOptions={auctionStatusOptions}
            required={MATERIALIZATION_REQUIRED.auctionStatus}
          />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewTextInput label="Inspection contact name" name="contactName" />
          <ReviewTextInput
            label="Inspection contact phone"
            name="contactPhone"
          />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewTextInput
            label="Auction officer name"
            name="generalOfficerName"
          />
          <ReviewTextInput
            label="Designation"
            name="generalOfficerDesignation"
          />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewMoneyInputs
            label="Increment price"
            amountName="incrementAmount"
            currencyName="reserveCurrency"
          />
          <ReviewMoneyInputs
            label="Increment price during extension"
            amountName="incrementExtensionAmount"
            currencyName="reserveCurrency"
          />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewTextInput
            label="Extension trigger window (minutes)"
            name="extensionTriggerWindowMinutes"
            type="number"
            min={0}
            max={2147483647}
            step={1}
          />
          <ReviewTextInput
            label="Extension duration (minutes)"
            name="extensionDurationMinutes"
            type="number"
            min={0}
            max={2147483647}
            step={1}
          />
        </ReviewFieldRow>
      </div>
    </section>
  );
}
