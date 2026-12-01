"use client";

import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";

type ConfirmDeleteDialogProps = {
  open: boolean;
  fileName: string;
  pending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

/** Small confirmation before soft-removing a photo or document. */
export function ConfirmDeleteDialog({
  open,
  fileName,
  pending,
  onCancel,
  onConfirm,
}: ConfirmDeleteDialogProps) {
  if (!open) {
    return null;
  }

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-ink-800/40 p-4">
      <div
        role="dialog"
        aria-labelledby="confirm-delete-title"
        className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl"
      >
        <h2
          id="confirm-delete-title"
          className="text-base font-semibold text-ink-800"
        >
          Delete file?
        </h2>
        <p className="mt-2 text-sm text-ink-500">
          Are you sure you want to delete{" "}
          <span className="font-medium text-ink-700">{fileName}</span>?
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={pending}
            className="border-danger-border bg-white text-error-700 hover:bg-danger-surface"
            onClick={onConfirm}
          >
            {pending ? "Deleting…" : "Delete"}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
