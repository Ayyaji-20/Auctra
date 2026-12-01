"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { loadReviewActivityAction } from "@/features/approval/activity-actions";
import { withoutDuplicateSteps } from "@/features/approval/lib/activity-history";
import { changesBetween } from "@/features/review/lib/changes";
import { friendlyNotice } from "@/lib/ui/friendly-notice";
import { formatDateTime } from "@/features/review/lib/format";
import type {
  ReviewActivityItem,
  ReviewActivityPage,
} from "@/lib/api/types/activity";
import type { ReviewSubjectKind } from "@/lib/api/types/approval";

const LABELS: Record<string, string> = {
  REVIEW_CASE_SUBMITTED_FOR_APPROVAL: "Submitted for approval",
  REVIEW_CASE_DRAFT_UPDATED: "Details updated",
  REVIEW_CASE_SUBJECT_CHANGES_REQUESTED: "Sent back for changes",
  REVIEW_CASE_SUBJECT_REJECTED: "Rejected",
  REVIEW_CASE_SUBJECT_APPROVAL_RETAINED: "Existing approval retained",
  REVIEW_CASE_PAIR_STEP_APPROVED: "Sign-off recorded",
  REVIEW_CASE_PAIR_STEP_CARRIED_FORWARD: "Sign-off retained",
  REVIEW_CASE_STEP_APPROVED: "Sign-off recorded",
  REVIEW_CASE_STEP_REJECTED: "Rejected",
  REVIEW_CASE_APPROVED: "Approved",
  REVIEW_CASE_REJECTED: "Rejected",
  REVIEW_CASE_SENT_BACK: "Sent back for changes",
  REVIEW_CASE_CHANGES_REQUESTED: "Sent back for changes",
  REVIEW_CASE_APPROVAL_RESET: "Approval reset",
  REVIEW_CASE_AWAITING_PUBLISH: "Ready to publish",
};

function ActivityEntry({ item }: { item: ReviewActivityItem }) {
  const decision = /CHANGES_REQUESTED|SENT_BACK|REJECTED/.test(item.action);
  const scope =
    item.scope === "CASE"
      ? "Review"
      : item.scope === "PROPERTY"
        ? "Property"
        : "Auction";
  const changes = changesBetween(
    item.changes.map((change) => ({
      path: change.path,
      catalogueValue: change.before,
      value: change.after,
    })),
  );
  return (
    <li>
      <div
        className={`rounded-xl border p-4 ${decision ? "border-error-200 bg-error-50" : "border-ink-200 bg-white"}`}
      >
        <h3
          className={`text-sm font-semibold ${decision ? "text-error-600" : "text-ink-800"}`}
        >
          {scope} ·{" "}
          {item.action === "REVIEW_CASE_SUBMITTED_FOR_APPROVAL" &&
          (item.cycle ?? 0) > 1
            ? "Resubmitted for approval"
            : (LABELS[item.action] ?? "Review activity")}
        </h3>
        {item.reasonNote ? (
          <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink-700">
            {item.reasonNote}
          </p>
        ) : null}
        <p className="mt-2 text-xs text-ink-500">
          {[
            item.actorName ? `by ${item.actorName}` : null,
            item.groupName,
            formatDateTime(item.createdAt),
            item.cycle !== null ? `Review cycle ${item.cycle}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {item.documents && (item.documents.added || item.documents.removed) ? (
          <p className="mt-2 text-sm text-ink-700">
            Documents: {item.documents.added} added, {item.documents.removed}{" "}
            removed
          </p>
        ) : null}
        {changes.length > 0 ? (
          <ul className="mt-3 divide-y divide-ink-100 border-t border-ink-200">
            {changes.map((change) => (
              <li key={change.field} className="py-2.5 text-sm">
                <p className="font-medium text-ink-700">{change.label}</p>
                <p className="mt-1 break-words text-ink-500">
                  <span className="text-xs text-ink-400">Before: </span>
                  {change.previous || (
                    <span className="text-ink-400">Not set</span>
                  )}
                </p>
                <p className="mt-0.5 break-words font-medium text-ink-800">
                  <span className="text-xs font-normal text-ink-400">
                    Now:{" "}
                  </span>
                  {change.current || (
                    <span className="font-normal text-ink-400">Removed</span>
                  )}
                </p>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

export function SubjectActivityHistory({
  id,
  kind,
  initial,
}: {
  id: string;
  kind: ReviewSubjectKind;
  initial: ReviewActivityPage;
}) {
  const [items, setItems] = useState(() => withoutDuplicateSteps(initial.items));
  const [cursor, setCursor] = useState(initial.nextCursor);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  function loadOlder() {
    if (!cursor || pending) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await loadReviewActivityAction(id, kind, cursor);
        if (!result.ok) {
          setError(friendlyNotice(result.message));
          return;
        }
        setItems((current) => {
          const existing = new Set(current.map((item) => item.id));
          return withoutDuplicateSteps([
            ...current,
            ...result.page.items.filter((item) => !existing.has(item.id)),
          ]);
        });
        setCursor(result.page.nextCursor);
      } catch {
        setError("Couldn't load older activity. Try again.");
      }
    });
  }
  return (
    <section
      aria-label={`${kind === "PROPERTY" ? "Property" : "Auction"} activity history`}
      className="space-y-4"
    >
      <p className="text-sm text-ink-500">Steps taken · newest first</p>
      <ol className="space-y-5">
        {items.map((item) => (
          <ActivityEntry key={item.id} item={item} />
        ))}
      </ol>
      {!items.length ? (
        <p className="rounded-xl border border-ink-200 bg-white p-5 text-sm text-ink-500">
          No steps taken yet.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-error-600">
          {error}
        </p>
      ) : null}
      {cursor ? (
        <button
          type="button"
          disabled={pending}
          onClick={loadOlder}
          className="inline-flex items-center gap-2 rounded-lg border border-ink-300 bg-white px-4 py-2 text-sm text-ink-700 disabled:opacity-50"
        >
          {pending ? (
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
          ) : null}
          {pending ? "Loading older activity…" : "Load older activity"}
        </button>
      ) : null}
    </section>
  );
}
