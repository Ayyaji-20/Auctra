"use client";

import { Dialog } from "radix-ui";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export type PairPublicationSummary = {
  propertyTitle: string;
  propertyReference: string;
  auction: { reference: string; startsAt: string | null };
};

type PublicationDialogProps = {
  summary: PairPublicationSummary;
  open: boolean;
  pending: boolean;
  error: string | null;
  update: boolean;
  republish: boolean;
  onClose: () => void;
  onConfirm: () => void;
};

export function PairPublicationDialogContent({
  pending,
  error,
  update,
  republish,
  onClose,
  onConfirm,
}: Omit<PublicationDialogProps, "open">) {
  const label = republish
    ? "Republish property & auction"
    : "Publish property & auction";
  return (
    <Dialog.Content
      aria-busy={pending}
      className="fixed left-1/2 top-1/2 z-50 w-[calc(100%_-_2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-ink-200 bg-white p-6 shadow-xl"
      onEscapeKeyDown={(event) => {
        if (pending) event.preventDefault();
      }}
      onInteractOutside={(event) => {
        if (pending) event.preventDefault();
      }}
    >
      <Dialog.Title className="text-xl font-semibold text-ink-900">
        {label}?
      </Dialog.Title>
      <Dialog.Description className="mt-2 text-sm text-ink-500">
        {update
          ? "Publish the approved changes to this property and its reviewed auction together."
          : "Make this property and its auction visible on the website."}
      </Dialog.Description>
      {error ? (
        <p role="alert" className="mt-4 text-sm text-error-700">
          {error}
        </p>
      ) : null}
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={pending} onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={pending}
          onClick={onConfirm}
          className="bg-brand text-white hover:bg-brand-active"
        >
          {pending ? (
            <>
              <Loader2 aria-hidden className="size-4 animate-spin" />
              Publishing…
            </>
          ) : error ? (
            "Retry publication"
          ) : (
            label
          )}
        </Button>
      </div>
    </Dialog.Content>
  );
}

export function PairPublicationDialog(props: PublicationDialogProps) {
  return (
    <Dialog.Root
      open={props.open}
      onOpenChange={(value) => {
        if (!value && !props.pending) props.onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-foreground/40" />
        <PairPublicationDialogContent {...props} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}
