"use client";

import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import { AutoResizeTextarea } from "@/features/review/components/AutoResizeTextarea";
import {
  ReviewAreaInputs,
  ReviewCountrySelect,
  ReviewField,
  ReviewFieldRow,
  ReviewMoneyInputs,
  ReviewSelectInput,
  ReviewTextInput,
  reviewControlClass,
  reviewControlErrorClass,
} from "@/features/review/components/ReviewFormFields";
import { MATERIALIZATION_REQUIRED } from "@/features/review/lib/draft";
import { isReviewFieldVisible } from "@/features/review/lib/form-config";
import type { ReviewDraftValues } from "@/features/review/lib/draft";
import { PROPERTY_FACING_OPTIONS } from "@/features/review/lib/property-facing";

type ReviewPropertyFieldsProps = {
  includeOwnerDetails?: boolean;
  showAssetClass?: boolean;
};

/** Property section of the review record form. */
export function ReviewPropertyFields({
  includeOwnerDetails = true,
  showAssetClass = true,
}: ReviewPropertyFieldsProps = {}) {
  const { values, originalValues, setValue, disabled, missingRequired, referenceData } =
    useReviewDraft();
  const subTypeOptions =
    referenceData.propertySubTypesByType[values.propertyType] ?? [];
  const stateOptions = referenceData.states;
  const possessionOptions = referenceData.possessionStatuses;
  const ownershipOptions = referenceData.ownershipTypes;
  const show = (name: keyof ReviewDraftValues) =>
    isReviewFieldVisible(values.propertyType, values.subType, name) ||
    Boolean(String(originalValues[name] || "").trim());

  const mapHref =
    values.latitude.trim() && values.longitude.trim()
      ? `https://www.google.com/maps?q=${encodeURIComponent(`${values.latitude},${values.longitude}`)}`
      : null;

  return (
    <section className="rounded-xl border border-ink-200 bg-white p-4 sm:p-5">
      <h3 className="text-sm font-semibold text-ink-800">Property details</h3>
      <p className="mt-1 text-xs text-ink-500">
        Fields marked * are required before this listing can be approved.
      </p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <ReviewFieldRow columns={3}>
          {showAssetClass ? <ReviewSelectInput
            label="Asset class"
            name="assetClass"
            labeledOptions={referenceData.assetClasses}
          /> : null}
          <ReviewSelectInput
            label="Property type"
            name="propertyType"
            labeledOptions={referenceData.propertyTypes}
            required={MATERIALIZATION_REQUIRED.propertyType}
          />
          <ReviewSelectInput
            label="Sub type"
            name="subType"
            labeledOptions={subTypeOptions}
            preserveUnknown
          />
        </ReviewFieldRow>
        <ReviewField id="review-field-title" label="Title" name="title" wide>
          <input
            className={reviewControlClass}
            value={values.title}
            disabled={disabled}
            onChange={(event) => setValue("title", event.target.value)}
          />
        </ReviewField>
        <ReviewField id="review-field-description" label="Description" name="description" wide>
          <AutoResizeTextarea
            minRows={3}
            className={`${reviewControlClass} min-h-16 resize-none overflow-hidden whitespace-pre-wrap`}
            value={values.description}
            disabled={disabled}
            onChange={(event) => setValue("description", event.target.value)}
          />
        </ReviewField>
        <ReviewSelectInput label="Available for loan offer" name="isLoanAvailable" labeledOptions={[{ code: "true", label: "Yes" }, { code: "false", label: "No" }]} />
        <ReviewTextInput
          label="Address line 1"
          name="line1"
          required={MATERIALIZATION_REQUIRED.addressLine1}
          wide
          multiline
        />
        <ReviewFieldRow columns={2}>
          <ReviewField
            id="review-field-city"
            label="City"
            name="city"
            required={MATERIALIZATION_REQUIRED.city}
            error={missingRequired.city}
          >
            <input
              className={
                missingRequired.city
                  ? reviewControlErrorClass
                  : reviewControlClass
              }
              value={values.city}
              disabled={disabled}
              aria-invalid={Boolean(missingRequired.city)}
              onChange={(event) => setValue("city", event.target.value)}
            />
          </ReviewField>
          <ReviewTextInput label="Locality" name="locality" />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewSelectInput
            label="State"
            name="state"
            labeledOptions={stateOptions}
            required={MATERIALIZATION_REQUIRED.state}
            preserveUnknown
          />
          <ReviewTextInput label="PIN code" name="postalCode" />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewCountrySelect label="Country" />
          <ReviewTextInput label="District" name="district" />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewAreaInputs
            label={
              isReviewFieldVisible(values.propertyType, values.subType, "builtUpValue")
                ? "Reported area"
                : "Land/plot area"
            }
            valueName="areaValue"
            unitName="areaUnit"
          />
          <ReviewSelectInput
            label="Possession"
            name="possessionStatus"
            labeledOptions={possessionOptions}
            preserveUnknown
          />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewMoneyInputs
            label="Indicative market value"
            amountName="indicativeAmount"
            currencyName="indicativeCurrency"
          />
          <ReviewTextInput label="Price per sq. ft (₹)" name="pricePerSqFeet" />
        </ReviewFieldRow>
        <ReviewFieldRow columns={2}>
          <ReviewTextInput label="Title deed type" name="titleDeedType" />
          <ReviewTextInput label="Legal action" name="legalAction" />
        </ReviewFieldRow>
        {show("builtUpValue") ? (
          <ReviewAreaInputs
            label="Built-up area"
            valueName="builtUpValue"
            unitName="builtUpUnit"
          />
        ) : null}
        {show("carpetValue") ? (
          <ReviewAreaInputs
            label="Carpet area"
            valueName="carpetValue"
            unitName="carpetUnit"
          />
        ) : null}
        <ReviewFieldRow columns={3}>
          <ReviewTextInput label="Latitude" name="latitude" />
          <ReviewTextInput
            label="Longitude"
            name="longitude"
            action={
              mapHref ? (
                <a
                  href={mapHref}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-brand underline-offset-2 hover:underline"
                >
                  Check on map ↗
                </a>
              ) : null
            }
          />
          <ReviewTextInput label="Nearest landmark" name="nearestLandmark" />
        </ReviewFieldRow>
        {show("isCorner") ? (
          <ReviewSelectInput
            label="Corner plot"
            name="isCorner"
            options={["true", "false"]}
          />
        ) : null}
        <ReviewSelectInput
          label="Facing"
          name="facing"
          labeledOptions={PROPERTY_FACING_OPTIONS}
        />
        {show("furnishing") ? (
          <ReviewTextInput label="Furnishing" name="furnishing" />
        ) : null}
        {show("floor") ? <ReviewTextInput label="Floor" name="floor" /> : null}
        {show("totalFloors") ? (
          <ReviewTextInput label="Total floors" name="totalFloors" />
        ) : null}
        {show("unitsOnFloor") ? (
          <ReviewTextInput label="Units on floor" name="unitsOnFloor" />
        ) : null}
        {show("rooms") ? <ReviewTextInput label="Rooms" name="rooms" /> : null}
        {show("bathrooms") ? (
          <ReviewTextInput label="Bathrooms" name="bathrooms" />
        ) : null}
        {show("carParking") ? (
          <ReviewTextInput label="Car parking" name="carParking" />
        ) : null}
        <ReviewTextInput label="Highlights" name="highlights" wide />
        <ReviewTextInput label="Amenities" name="amenities" wide />
        {show("projectName") ? (
          <ReviewTextInput label="Project name" name="projectName" />
        ) : null}
        {show("developerName") ? (
          <ReviewTextInput label="Developer name" name="developerName" />
        ) : null}
        {show("ageOfConstruction") ? (
          <ReviewTextInput
            label="Age of construction"
            name="ageOfConstruction"
          />
        ) : null}
        <ReviewTextInput label="Water availability" name="waterAvailability" />
        <ReviewTextInput label="Electricity status" name="electricityStatus" />
        <ReviewFieldRow columns={2}>
          <ReviewTextInput
            label="Symbolic possession on"
            name="symbolicPossessionOn"
          />
          <ReviewTextInput
            label="Physical possession on"
            name="physicalPossessionOn"
          />
        </ReviewFieldRow>

        {includeOwnerDetails ? (
          <>
            <div className="sm:col-span-2 mt-2 border-t border-ink-200 pt-4">
              <h4 className="text-sm font-semibold text-ink-800">Owner details</h4>
            </div>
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
          </>
        ) : null}
      </div>
    </section>
  );
}
