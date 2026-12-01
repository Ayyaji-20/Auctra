"use client";

import { useState, type MouseEvent } from "react";
import { focusReviewField } from "@/features/review/lib/focus-field";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import type { ValidationErrorItem } from "@/lib/api/types/review";
import type { ReviewDraftValues } from "@/features/review/lib/draft";
import { fieldForPath, issueSeverity } from "@/features/review/lib/format";

type ReviewIssuesProps = {
  errors: ValidationErrorItem[];
};

const FIELD_SECTION: Partial<Record<keyof ReviewDraftValues, string>> = {
  propertyType: "Property details",
  line1: "Property details",
  city: "Property details",
  state: "Property details",
  facing: "Property details",
  reserveAmount: "Auction details",
  auctionStatus: "Auction details",
  auctionStartsAt: "Auction details",
};

const FIELD_FIXED: Partial<Record<keyof ReviewDraftValues, string>> = {
  propertyType: "Property type added",
  line1: "Address added",
  city: "City added",
  state: "State added",
  facing: "Facing direction set",
  reserveAmount: "Reserve price added",
  auctionStatus: "Auction status set",
  auctionStartsAt: "Auction start time added",
};

type IssueRow = {
  key: string;
  tone: "blocking" | "warning" | "fixed" | "check";
  message: string;
  section?: string;
  field?: keyof ReviewDraftValues;
  anchorId?: string;
};

/** Issues found — missing required fields, server checks, then FIXED once filled. */
export function ReviewIssues({ errors }: ReviewIssuesProps) {
  const { missingRequired } = useReviewDraft();
  const [openedMissing] = useState(
    () => Object.keys(missingRequired) as Array<keyof ReviewDraftValues>,
  );

  const missingKeys = new Set(Object.keys(missingRequired));
  const relevantKeys = Array.from(
    new Set([
      ...openedMissing,
      ...(Object.keys(missingRequired) as Array<keyof ReviewDraftValues>),
    ]),
  );
  const rows: IssueRow[] = [];

  for (const key of relevantKeys) {
    const section = FIELD_SECTION[key];
    if (missingKeys.has(key)) {
      rows.push({
        key: `required-${key}`,
        tone: "blocking",
        message: missingRequired[key] ?? "Required",
        section,
        field: key,
      });
    } else {
      rows.push({
        key: `fixed-${key}`,
        tone: "fixed",
        message: FIELD_FIXED[key] ?? "Updated",
        section,
      });
    }
  }

  for (const error of errors) {
    const field = fieldForPath(error.path);
    if (field && openedMissing.includes(field)) {
      continue;
    }
    rows.push({
      key: `${error.code}-${error.path}`,
      tone: issueSeverity(error.code),
      message: error.message,
      section: error.path,
      field: fieldForPath(error.path),
    });
  }

  const blocking = rows.filter((row) => row.tone === "blocking").length;
  const warnings = rows.filter((row) => row.tone === "warning").length;
  const ordered = [
    ...rows.filter((row) => row.tone === "blocking"),
    ...rows.filter((row) => row.tone === "warning"),
    ...rows.filter((row) => row.tone === "check"),
    ...rows.filter((row) => row.tone === "fixed"),
  ];

  if (ordered.length === 0) {
    return null;
  }

  function focusField(
    event: MouseEvent<HTMLElement>,
    field: keyof ReviewDraftValues,
  ) {
    event.preventDefault();
    focusReviewField(field);
  }

  function handleRowClick(
    event: MouseEvent<HTMLElement>,
    row: IssueRow,
  ) {
    if (row.field) {
      focusField(event, row.field);
    } else if (row.anchorId) {
      event.preventDefault();
      const el = document.getElementById(row.anchorId);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }

  return (
    <section className="rounded-xl border border-ink-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink-800">Issues found</h3>
        {blocking === 0 ? (
          <p className="text-xs font-medium text-success-700">
            No blocking issues
          </p>
        ) : (
          <p className="text-xs">
            <span className="font-medium text-error-700">
              {blocking} blocking
            </span>
            {warnings > 0 ? (
              <span className="text-warning-700">
                {" "}
                · {warnings} warning{warnings === 1 ? "" : "s"}
              </span>
            ) : null}
          </p>
        )}
      </div>
      {ordered.length > 0 ? (
        <ul className="mt-3 grid gap-2 text-sm">
          {ordered.map((row) => {
            const isClickable = Boolean(row.field || row.anchorId);
            const content = (
              <>
                <div className="flex min-w-0 items-baseline gap-2.5">
                  <span
                    className={
                      row.tone === "fixed"
                        ? "shrink-0 text-[11px] font-semibold tracking-wide text-success-700 uppercase"
                        : row.tone === "blocking"
                          ? "shrink-0 text-[11px] font-semibold tracking-wide text-error-700 uppercase"
                          : row.tone === "check"
                            ? "shrink-0 text-[11px] font-semibold tracking-wide text-info-700 uppercase"
                            : "shrink-0 text-[11px] font-semibold tracking-wide text-warning-700 uppercase"
                    }
                  >
                    {row.tone === "fixed"
                      ? "Fixed"
                      : row.tone === "blocking"
                        ? "Blocking"
                        : row.tone === "check"
                          ? "Check"
                          : "Warning"}
                  </span>
                  <p className="min-w-0 text-left font-medium text-ink-800">
                    {row.message}
                  </p>
                </div>
                {row.section ? (
                  <span className="shrink-0 text-xs text-ink-500">
                    {row.section}
                  </span>
                ) : null}
              </>
            );

            return (
              <li key={row.key}>
                {isClickable ? (
                  <button
                    type="button"
                    onClick={(event) => handleRowClick(event, row)}
                    className="flex w-full items-baseline justify-between gap-3 rounded-lg border border-ink-200 bg-transparent px-3 py-2 text-left cursor-pointer hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 transition-colors"
                  >
                    {content}
                  </button>
                ) : (
                  <div className="flex w-full items-baseline justify-between gap-3 rounded-lg border border-ink-200 px-3 py-2">
                    {content}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
