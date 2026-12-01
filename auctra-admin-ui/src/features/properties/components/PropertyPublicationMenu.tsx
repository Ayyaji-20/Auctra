"use client";

import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import {
  archivePropertyAction,
  publishPropertyAction,
  sendBackPropertyUpdateAction,
  unpublishPropertyAction,
  type PublicationActionState,
} from "@/features/properties/actions";
import {
  PairPublicationDialog,
  type PairPublicationSummary,
} from "@/features/properties/components/PairPublicationDialog";
import { SaveOverlay } from "@/components/shared/SaveOverlay";
import {
  PublicationNoteDialog,
  type PublicationNoteKind,
} from "@/features/properties/components/PublicationNoteDialog";
import { publicationActions } from "@/features/properties/lib/publication-actions";
import { Button } from "@/components/ui/button";
import type {
  PublicationReviewCase,
  PublishingStatus,
  WebsiteState,
} from "@/lib/api/types/catalogue";
import type { PublicationUnpublishReasonCode } from "@/features/properties/api/publications";
import type { ReferenceOption } from "@/lib/reference-data";
import { recordHeaderMenuPanel } from "@/features/catalogue/lib/property-detail-header";
import { friendlyNotice } from "@/lib/ui/friendly-notice";
import { useToastStore } from "@/stores/toast-store";
import { useQueueBadges } from "@/hooks/useQueueBadges";

const MENU_ITEM =
  "block w-full px-3 py-2 text-left text-sm transition-colors hover:bg-brand/10 hover:text-brand disabled:cursor-not-allowed disabled:text-ink-400 disabled:hover:bg-transparent disabled:hover:text-ink-400";

function MenuItem({
  disabled,
  onSelect,
  children,
}: {
  disabled: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className={MENU_ITEM}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
    >
      {children}
    </button>
  );
}

type PropertyPublicationMenuProps = {
  summary?: PairPublicationSummary | null;
  publicationOnly?: boolean;
  propertyId: string;
  publicId: string;
  version: number;
  websiteState: WebsiteState;
  publishingStatus?: PublishingStatus;
  /** From reference-data unpublishReasonCodes. */
  unpublishReasonCodes: ReferenceOption[];
  isFullyApproved?: boolean;
  /** An approved update is waiting to be published. */
  updateReady?: boolean;
  reviewCase?: PublicationReviewCase | null;
};

/** Publish, unpublish, and archive for a steward-materialized property. */
export function PropertyPublicationMenu({
  summary,
  publicationOnly = false,
  propertyId,
  publicId,
  version,
  websiteState,
  publishingStatus,
  unpublishReasonCodes,
  isFullyApproved = true,
  updateReady = false,
  reviewCase,
}: PropertyPublicationMenuProps) {
  const router = useRouter();
  const { refreshBadges } = useQueueBadges();
  const pushToast = useToastStore((state) => state.push);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<PublicationNoteKind | null>(null);
  const publishing = useRef(false);
  const [publishDialog, setPublishDialog] = useState<
    "publish" | "update" | null
  >(null);
  const [pending, setPending] = useState(false);
  const [overlay, setOverlay] = useState<"idle" | "saving" | "saved">("idle");
  const [overlayLabels, setOverlayLabels] = useState({
    pending: "Publishing…",
    done: "Published",
  });
  const [reasonIndex, setReasonIndex] = useState(0);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  function startOverlay(pendingLabel: string, doneLabel: string) {
    setOverlayLabels({ pending: pendingLabel, done: doneLabel });
    setOverlay("saving");
    setPending(true);
  }

  function finishOverlay(ok: boolean, doneLabel: string) {
    setPending(false);
    if (!ok) {
      setOverlay("idle");
      return;
    }
    setOverlay("saved");
    window.setTimeout(() => setOverlay("idle"), 1200);
    pushToast(doneLabel, "success");
    void refreshBadges();
    router.refresh();
  }

  function confirmPublish(update = false) {
    setOpen(false);
    setError(null);
    setPublishDialog(update ? "update" : "publish");
  }

  async function handlePublish() {
    if (publishing.current || !summary || !isFullyApproved) return;
    publishing.current = true;
    const update = publishDialog === "update";
    startOverlay("Publishing property & auction…", "Published");
    setError(null);
    try {
      const result = await publishPropertyAction({
        propertyId,
        publicId,
        version,
        update,
        reviewCase: reviewCase ?? undefined,
      });
      if (!result.ok) {
        setError(friendlyNotice(result.message));
        finishOverlay(false, result.message);
        if (result.stale) router.refresh();
        return;
      }
      setPublishDialog(null);
      finishOverlay(true, "Property and auction published successfully.");
    } catch {
      setError(
        "Couldn't confirm publishing. Reload the page and check the status before trying again.",
      );
      finishOverlay(false, "");
    } finally {
      publishing.current = false;
    }
  }

  /** Runs one dialog action; failures keep the dialog open and never leave the overlay up. */
  async function runDialogAction(
    pendingLabel: string,
    doneLabel: string,
    action: () => Promise<PublicationActionState>,
  ) {
    startOverlay(pendingLabel, doneLabel);
    setError(null);
    let result: PublicationActionState;
    try {
      result = await action();
    } catch {
      result = { ok: false, message: "Couldn't save this. Try again." };
    }
    if (!result.ok) {
      setError(friendlyNotice(result.message));
      finishOverlay(false, result.message);
      // Someone changed the property first: reload so a retry sends the current version.
      if (result.stale) router.refresh();
      return;
    }
    setDialog(null);
    finishOverlay(true, result.message);
  }

  function openDialog(kind: PublicationNoteKind) {
    setOpen(false);
    setError(null);
    setNote("");
    setReasonIndex(0);
    setDialog(kind);
  }

  async function handleUnpublish() {
    const selected =
      unpublishReasonCodes[reasonIndex] ?? unpublishReasonCodes[0];
    if (!selected) {
      setError("Select a reason.");
      return;
    }
    await runDialogAction("Unpublishing…", "Unpublished", () =>
      unpublishPropertyAction({
        propertyId,
        publicId,
        version,
        reasonCode: selected.code as PublicationUnpublishReasonCode,
        reasonNote: note.trim() || undefined,
      }),
    );
  }

  async function handleSendBack() {
    const text = note.trim();
    if (!text) {
      setError("Add a note so the steward knows what to fix.");
      return;
    }
    await runDialogAction("Sending back…", "Sent back", () =>
      sendBackPropertyUpdateAction({ propertyId, publicId, version, note: text }),
    );
  }

  async function handleArchive() {
    const reason = note.trim();
    if (!reason) {
      setError("Add a reason for archiving this property.");
      return;
    }
    await runDialogAction("Archiving…", "Archived", () =>
      archivePropertyAction({ propertyId, publicId, version, reason }),
    );
  }

  const { canPublish, canRepublish, canUnpublish, canArchive } =
    publicationActions(publishingStatus, websiteState);

  return (
    <div className="relative">
      {summary ? (
        <PairPublicationDialog
          summary={summary}
          open={publishDialog !== null}
          pending={pending}
          error={error}
          update={publishDialog === "update"}
          republish={canRepublish}
          onClose={() => setPublishDialog(null)}
          onConfirm={() => void handlePublish()}
        />
      ) : null}
      <SaveOverlay
        state={overlay}
        pendingLabel={overlayLabels.pending}
        doneLabel={overlayLabels.done}
      />
      <Button
        type="button"
        disabled={pending}
        className="h-9 gap-1.5 rounded-full bg-brand px-4 text-white hover:bg-brand/90"
        onClick={() => setOpen((current) => !current)}
      >
        Actions
        <ChevronDown className="size-4" />
      </Button>
      {open ? (
        <>
          <button
            type="button"
            className="fixed inset-0 z-10 cursor-default"
            aria-label="Close actions menu"
            onClick={() => setOpen(false)}
          />
          <div
            className={`${recordHeaderMenuPanel} min-w-64 max-w-[calc(100vw-2rem)] py-1`}
          >
            {isFullyApproved && !summary ? (
              <p className="px-3 py-2 text-xs text-ink-500">
                The reviewed auction could not be identified. Reload the
                property before publishing.
              </p>
            ) : null}
            {updateReady && isFullyApproved ? (
              <>
                <MenuItem disabled={pending || !summary} onSelect={() => confirmPublish(true)}>
                  Publish property &amp; auction
                </MenuItem>
                {!publicationOnly ? (
                  <MenuItem disabled={pending} onSelect={() => openDialog("sendBack")}>
                    Send back update
                  </MenuItem>
                ) : null}
                <div className="my-1 border-t border-ink-200" />
              </>
            ) : null}
            {isFullyApproved && !updateReady ? (
              <>
                <MenuItem disabled={pending || !canPublish || !summary} onSelect={() => confirmPublish()}>
                  Publish property &amp; auction
                </MenuItem>
                <MenuItem disabled={pending || !canRepublish || !summary} onSelect={() => confirmPublish()}>
                  Republish property &amp; auction
                </MenuItem>
              </>
            ) : null}
            {!publicationOnly ? (
              <>
                <MenuItem disabled={pending || !canUnpublish} onSelect={() => openDialog("unpublish")}>
                  Unpublish
                </MenuItem>
                <MenuItem disabled={pending || !canArchive} onSelect={() => openDialog("archive")}>
                  Archive
                </MenuItem>
              </>
            ) : null}
          </div>
        </>
      ) : null}
      {dialog ? (
        <PublicationNoteDialog
          kind={dialog}
          reasons={unpublishReasonCodes}
          reasonIndex={reasonIndex}
          onReasonChange={setReasonIndex}
          note={note}
          onNoteChange={setNote}
          error={error}
          pending={pending}
          onCancel={() => setDialog(null)}
          onConfirm={() =>
            void (dialog === "unpublish"
              ? handleUnpublish()
              : dialog === "sendBack"
                ? handleSendBack()
                : handleArchive())
          }
        />
      ) : null}
    </div>
  );
}
