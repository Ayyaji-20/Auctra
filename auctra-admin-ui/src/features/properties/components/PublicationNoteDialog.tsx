"use client";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { ReferenceOption } from "@/lib/reference-data";

/** The API rejects publication notes and reasons longer than this. */
const NOTE_MAX_LENGTH = 500;

export type PublicationNoteKind = "unpublish" | "archive" | "sendBack";

const COPY: Record<
  PublicationNoteKind,
  { title: string; noteLabel: string; confirm: string }
> = {
  unpublish: {
    title: "Unpublish this property?",
    noteLabel: "Note (optional)",
    confirm: "Unpublish",
  },
  sendBack: {
    title: "Send this update back?",
    noteLabel: "Note for the steward",
    confirm: "Send back",
  },
  archive: {
    title: "Archive this property?",
    noteLabel: "Reason",
    confirm: "Archive",
  },
};

export function PublicationNoteDialog({
  kind,
  reasons,
  reasonIndex,
  onReasonChange,
  note,
  onNoteChange,
  error,
  pending,
  onCancel,
  onConfirm,
}: {
  kind: PublicationNoteKind;
  reasons: ReferenceOption[];
  reasonIndex: number;
  onReasonChange: (index: number) => void;
  note: string;
  onNoteChange: (note: string) => void;
  error: string | null;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const copy = COPY[kind];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-4">
      <div
        role="dialog"
        className="w-full max-w-md rounded-2xl bg-background p-6 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="text-lg font-semibold">{copy.title}</h2>
        {kind === "sendBack" ? (
          <p className="mt-3 text-sm text-muted-foreground">
            The steward gets your note and the update goes through approval
            again. The website stays as it is.
          </p>
        ) : kind === "unpublish" ? (
          <fieldset className="mt-5 grid gap-3">
            <legend className="text-sm font-medium">Reason</legend>
            {reasons.length === 0 ? (
              <p className="text-sm text-danger">
                Couldn&apos;t load the unpublish reasons. Reload the page and try again.
              </p>
            ) : null}
            {reasons.map((option, index) => (
              <label key={option.code} className="flex items-center gap-3 text-sm">
                <input
                  type="radio"
                  name="unpublish-reason"
                  checked={reasonIndex === index}
                  onChange={() => onReasonChange(index)}
                  className="size-4 accent-foreground"
                />
                {option.label}
              </label>
            ))}
          </fieldset>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            Archive retires this listing. It cannot be published again.
          </p>
        )}
        <div className="mt-4">
          <Label htmlFor="publication-note">{copy.noteLabel}</Label>
          <textarea
            id="publication-note"
            value={note}
            onChange={(event) => onNoteChange(event.target.value)}
            maxLength={NOTE_MAX_LENGTH}
            className="mt-1 min-h-16 w-full rounded-lg border border-input px-3 py-2 text-sm"
          />
        </div>
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
        <div className="mt-6 flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={pending || (kind === "unpublish" && reasons.length === 0)}
            onClick={onConfirm}
          >
            {pending ? "Saving…" : copy.confirm}
          </Button>
        </div>
      </div>
    </div>
  );
}
