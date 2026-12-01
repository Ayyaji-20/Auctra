"use client";

import { ChevronRight } from "lucide-react";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import {
  changesFromPreviousRun,
  changesFromRecrawl,
  type FieldChange,
} from "@/features/review/lib/changes";
import { focusReviewField } from "@/features/review/lib/focus-field";

export function ReviewChangesSummary({
  detail,
  linkToFields = true,
}: {
  detail: ReviewCaseDetail;
  /** Review form jumps to the field. Approval pages are a plain comparison. */
  linkToFields?: boolean;
}) {
  const onSelect = linkToFields
    ? (change: FieldChange) => focusReviewField(change.field)
    : undefined;
  return (
    <>
      <ChangesCard
        title="Changes from latest crawl"
        changes={changesFromRecrawl(detail)}
        onSelect={onSelect}
      />
      <ChangesCard
        title="Changes since last approval"
        changes={changesFromPreviousRun(detail)}
        onSelect={onSelect}
      />
    </>
  );
}

/** Field · Before · Now table; rows are links only when onSelect is given. */
export function ChangesCard({
  title,
  changes,
  onSelect,
}: {
  title: string;
  changes: FieldChange[];
  onSelect?: (change: FieldChange) => void;
}) {
  if (changes.length === 0) return null;
  const columns = onSelect
    ? "sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)_1rem]"
    : "sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)]";

  return (
    <section className="rounded-xl border border-ink-200 bg-white">
      <div className="flex items-baseline justify-between gap-3 border-b border-ink-200 px-4 py-3">
        <h3 className="text-sm font-semibold text-ink-800">{title}</h3>
        <span className="text-xs text-ink-500">
          {changes.length} {changes.length === 1 ? "field" : "fields"} updated
        </span>
      </div>

      <div
        className={`hidden gap-4 bg-ink-50 px-4 py-2 text-xs font-medium text-ink-500 sm:grid ${columns}`}
      >
        <span>Field</span>
        <span>Before</span>
        <span>Now</span>
      </div>

      <ul className="divide-y divide-ink-100">
        {changes.map((change) => {
          const cells = (
            <>
              <span className="font-medium text-ink-700 group-hover:text-brand">
                {change.label}
              </span>
              <span className="col-start-1 min-w-0 break-words text-ink-500 sm:col-start-auto">
                <span className="text-xs text-ink-400 sm:hidden">
                  Before:{" "}
                </span>
                {change.previous || (
                  <span className="text-ink-400">Not set</span>
                )}
              </span>
              <span className="col-start-1 min-w-0 break-words font-medium text-ink-800 sm:col-start-auto">
                <span className="text-xs font-normal text-ink-400 sm:hidden">
                  Now:{" "}
                </span>
                {change.current || (
                  <span className="font-normal text-ink-400">Removed</span>
                )}
              </span>
            </>
          );
          return (
            <li key={change.field}>
              {onSelect ? (
                <button
                  type="button"
                  onClick={() => onSelect(change)}
                  title={`Go to ${change.label}`}
                  className={`group grid w-full grid-cols-[minmax(0,1fr)_1rem] gap-x-4 gap-y-1 px-4 py-2.5 text-left text-sm hover:bg-ink-50 ${columns}`}
                >
                  {cells}
                  <ChevronRight
                    className="col-start-2 row-start-1 size-4 self-center text-ink-400 group-hover:text-brand sm:col-start-4"
                    aria-hidden
                  />
                </button>
              ) : (
                <div
                  className={`grid gap-x-4 gap-y-1 px-4 py-2.5 text-sm ${columns}`}
                >
                  {cells}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
