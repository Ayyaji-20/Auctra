"use client";

import type { ReactNode } from "react";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import { COUNTRY_OPTIONS, CURRENCIES } from "@/features/review/lib/form-config";
import type { ReviewDraftValues } from "@/features/review/lib/draft";
import { AutoResizeTextarea } from "@/features/review/components/AutoResizeTextarea";
import { NativeSelectWrap } from "@/components/ui/NativeSelectWrap";
import {
  FIELD_SELECT_CLASS,
  FIELD_SELECT_ERROR_CLASS,
} from "@/lib/ui/select-class";

export const reviewControlClass =
  "mt-1.5 w-full rounded-md border border-ink-300 bg-white px-3 py-2 text-sm text-ink-800 outline-none focus:border-brand disabled:bg-ink-50";

export const reviewControlErrorClass =
  "mt-1.5 w-full rounded-md border border-error-500 bg-white px-3 py-2 text-sm text-ink-800 outline-none focus:border-error-700 disabled:bg-ink-50";

function controlClass(invalid: boolean) {
  return invalid ? reviewControlErrorClass : reviewControlClass;
}

function selectClass(invalid: boolean) {
  return invalid
    ? `mt-1.5 w-full ${FIELD_SELECT_ERROR_CLASS}`
    : `mt-1.5 w-full ${FIELD_SELECT_CLASS}`;
}

export function ReviewField({
  label,
  required,
  error,
  wide,
  className,
  id,
  action,
  children,
}: {
  label: string;
  required?: boolean;
  error?: string;
  wide?: boolean;
  className?: string;
  id?: string;
  name?: keyof ReviewDraftValues;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label
      id={id}
      className={[wide ? "sm:col-span-2" : undefined, className, "scroll-mt-24"]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-500">
          {label}
          {required ? <span className="text-error-700"> *</span> : null}
        </span>
        {action ? (
          <span
            onClick={(e) => e.stopPropagation()}
            className="text-xs"
          >
            {action}
          </span>
        ) : null}
      </div>
      {children}
      {error ? <p className="mt-1 text-xs text-error-700">{error}</p> : null}
    </label>
  );
}

/** Groups fields on one row inside the 2-column form grid. */
export function ReviewFieldRow({
  columns,
  children,
}: {
  columns: 2 | 3;
  children: ReactNode;
}) {
  return (
    <div
      className={
        columns === 3
          ? "grid gap-3 sm:col-span-2 sm:grid-cols-3"
          : "grid gap-3 sm:col-span-2 sm:grid-cols-2"
      }
    >
      {children}
    </div>
  );
}

export function ReviewTextInput({
  label,
  name,
  required,
  wide,
  multiline,
  action,
  type = "text",
  min,
  max,
  step,
}: {
  label: string;
  name: keyof ReviewDraftValues;
  required?: boolean;
  wide?: boolean;
  multiline?: boolean;
  action?: ReactNode;
  type?: "text" | "number";
  min?: number;
  max?: number;
  step?: number;
}) {
  const { values, setValue, disabled, missingRequired } = useReviewDraft();
  const error = missingRequired[name];
  const className = controlClass(Boolean(error));
  return (
    <ReviewField
      id={`review-field-${name}`}
      label={label}
      name={name}
      required={required}
      error={error}
      wide={wide}
      action={action}
    >
      {multiline ? (
        <AutoResizeTextarea
          minRows={1}
          className={`${className} min-h-[38px] resize-none overflow-hidden whitespace-pre-wrap`}
          value={values[name]}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          onChange={(event) => setValue(name, event.target.value)}
        />
      ) : (
        <input
          type={type}
          min={min}
          max={max}
          step={step}
          className={className}
          value={values[name]}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          onChange={(event) => setValue(name, event.target.value)}
        />
      )}
    </ReviewField>
  );
}

export function ReviewSelectInput({
  label,
  name,
  options,
  labeledOptions,
  required,
  hint,
  preserveUnknown,
}: {
  label: string;
  name: keyof ReviewDraftValues;
  options?: readonly string[];
  labeledOptions?: readonly { code: string; label: string }[];
  required?: boolean;
  hint?: string;
  /** Keeps scraped values that are not in the option list selectable. */
  preserveUnknown?: boolean;
}) {
  const { values, setValue, disabled, missingRequired } = useReviewDraft();
  const error = required ? missingRequired[name] : undefined;
  const current = values[name];
  const entries =
    labeledOptions ?? (options ?? []).map((code) => ({ code, label: code }));
  const codes = entries.map((entry) => entry.code);
  const unknown = preserveUnknown && current && !codes.includes(current);
  return (
    <ReviewField
      id={`review-field-${name}`}
      label={label}
      name={name}
      required={required}
      error={error}
    >
      <NativeSelectWrap className="mt-1.5">
        <select
          className={selectClass(Boolean(error)).replace("mt-1.5 ", "")}
          value={values[name]}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          onChange={(event) => setValue(name, event.target.value)}
        >
          <option value="">—</option>
          {entries.map((entry) => (
            <option key={entry.code} value={entry.code}>
              {entry.label}
            </option>
          ))}
          {unknown ? <option value={current}>{current}</option> : null}
        </select>
      </NativeSelectWrap>
      {hint && !error ? (
        <p className="mt-1 text-xs text-ink-500">{hint}</p>
      ) : null}
    </ReviewField>
  );
}

export function ReviewCountrySelect({ label }: { label: string }) {
  const { values, setValue, disabled } = useReviewDraft();
  return (
    <ReviewField id="review-field-country" label={label}>
      <NativeSelectWrap className="mt-1.5">
        <select
          className={`w-full ${FIELD_SELECT_CLASS}`}
          value={values.country || "IN"}
          disabled={disabled}
          onChange={(event) => setValue("country", event.target.value)}
        >
          {COUNTRY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </NativeSelectWrap>
    </ReviewField>
  );
}

export function ReviewMoneyInputs({
  label,
  amountName,
  currencyName,
  required,
}: {
  label: string;
  amountName: keyof ReviewDraftValues;
  currencyName: keyof ReviewDraftValues;
  required?: boolean;
}) {
  const { values, setValue, disabled, missingRequired } = useReviewDraft();
  const error = missingRequired[amountName];
  return (
    <ReviewField
      id={`review-field-${amountName}`}
      label={label}
      name={amountName}
      required={required}
      error={error}
    >
      <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_7.5rem] gap-2">
        <input
          className={controlClass(Boolean(error)).replace("mt-1.5 ", "")}
          value={values[amountName]}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          onChange={(event) => setValue(amountName, event.target.value)}
        />
        <NativeSelectWrap>
          <select
            className={`w-full ${FIELD_SELECT_CLASS}`}
            value={values[currencyName] || "INR"}
            disabled={disabled}
            onChange={(event) => setValue(currencyName, event.target.value)}
          >
            {CURRENCIES.map((currency) => (
              <option key={currency} value={currency}>
                {currency}
              </option>
            ))}
          </select>
        </NativeSelectWrap>
      </div>
    </ReviewField>
  );
}

export function ReviewDateTimeInput({
  label,
  name,
  required,
}: {
  label: string;
  name: keyof ReviewDraftValues;
  required?: boolean;
}) {
  const { values, setValue, disabled, missingRequired } = useReviewDraft();
  const error = required ? missingRequired[name] : undefined;
  return (
    <ReviewField
      id={`review-field-${name}`}
      label={label}
      name={name}
      required={required}
      error={error}
    >
      <input
        type="datetime-local"
        className={controlClass(Boolean(error))}
        value={values[name]}
        disabled={disabled}
        aria-invalid={Boolean(error)}
        onChange={(event) => setValue(name, event.target.value)}
      />
    </ReviewField>
  );
}

export function ReviewAreaInputs({
  label,
  valueName,
  unitName,
}: {
  label: string;
  valueName: keyof ReviewDraftValues;
  unitName: keyof ReviewDraftValues;
}) {
  const { values, setValue, disabled, referenceData } = useReviewDraft();
  return (
    <ReviewField id={`review-field-${valueName}`} label={label} name={valueName}>
      <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_7.5rem] gap-2">
        <input
          className="w-full rounded-md border border-ink-300 bg-white px-3 py-2 text-sm text-ink-800 outline-none focus:border-brand disabled:bg-ink-50"
          value={values[valueName]}
          disabled={disabled}
          onChange={(event) => setValue(valueName, event.target.value)}
        />
        <NativeSelectWrap>
          <select
            className={`w-full ${FIELD_SELECT_CLASS}`}
            value={values[unitName]}
            disabled={disabled}
            onChange={(event) => setValue(unitName, event.target.value)}
          >
            <option value="">—</option>
            {referenceData.areaUnits.map((unit) => (
              <option key={unit.code} value={unit.code}>
                {unit.label}
              </option>
            ))}
          </select>
        </NativeSelectWrap>
      </div>
    </ReviewField>
  );
}
