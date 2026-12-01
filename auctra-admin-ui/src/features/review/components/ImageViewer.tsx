"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ImageIcon,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDeleteDialog } from "@/features/review/components/ConfirmDeleteDialog";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import { downloadAllFiles, downloadFile } from "@/lib/download";

export type ReviewImage = {
  fileName: string;
  label: string;
  url?: string | null;
  checksumSha256?: string;
};

type ImageViewerProps = {
  images?: ReviewImage[];
  gridClassName?: string;
};

type MediaLightboxItem = {
  fileName: string;
  label?: string;
  url?: string | null;
};

export function MediaLightbox({
  images,
  initialIndex,
  onClose,
}: {
  images: MediaLightboxItem[];
  initialIndex: number;
  onClose: () => void;
}) {
  const safeIndex = Math.min(
    Math.max(initialIndex, 0),
    Math.max(images.length - 1, 0),
  );
  const [index, setIndex] = useState(safeIndex);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
      if (event.key === "ArrowLeft" && index > 0) {
        setIndex(index - 1);
      }
      if (event.key === "ArrowRight" && index < images.length - 1) {
        setIndex(index + 1);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [index, images.length, onClose]);

  const current = images[index] ?? images[0];
  if (!current?.url) {
    return null;
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[80] bg-viewer-backdrop/95 p-4 sm:p-8"
      onClick={onClose}
    >
      <div className="pointer-events-none mx-auto flex h-full max-w-6xl flex-col">
        <div className="pointer-events-auto mb-3 flex justify-end">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            aria-label="Close image preview"
            className="inline-flex size-9 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white hover:bg-white/15"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="flex flex-1 items-center justify-center gap-3">
          <button
            type="button"
            aria-label="Previous image"
            onClick={(e) => {
              e.stopPropagation();
              setIndex((value) => value - 1);
            }}
            disabled={index <= 0}
            className={`pointer-events-auto inline-flex size-10 shrink-0 items-center justify-center rounded-full border border-white/20 ${index > 0 ? "bg-black/20 text-white hover:bg-black/35" : "invisible"}`}
          >
            <ChevronLeft className="size-5" />
          </button>
          <div
            className="pointer-events-auto flex max-h-[80vh] min-w-0 flex-1 max-w-full items-center justify-center overflow-hidden rounded-xl bg-viewer-surface"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={current.url}
              alt={current.fileName}
              className="max-h-[80vh] max-w-full object-contain"
            />
          </div>
          <button
            type="button"
            aria-label="Next image"
            onClick={(e) => {
              e.stopPropagation();
              setIndex((value) => value + 1);
            }}
            disabled={index >= images.length - 1}
            className={`pointer-events-auto inline-flex size-10 shrink-0 items-center justify-center rounded-full border border-white/20 ${index < images.length - 1 ? "bg-black/20 text-white hover:bg-black/35" : "invisible"}`}
          >
            <ChevronRight className="size-5" />
          </button>
        </div>
        <div className="pointer-events-auto mt-3 text-center text-sm text-white/90">
          <div className="font-medium">{current.fileName}</div>
          {current.label ? (
            <div className="mt-0.5 text-white/70">{current.label}</div>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Thumbnail grid plus lightbox — mock 10 tiles, mock 13 overlay. */
export function ImageViewer({
  images = [],
  gridClassName = "grid-cols-2",
}: ImageViewerProps) {
  const { disabled, mediaBusy, hideDocument } = useReviewDraft();
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ReviewImage | null>(null);
  const editable = !disabled;
  const downloadable = images.filter(
    (image): image is ReviewImage & { url: string } => Boolean(image.url),
  );

  async function handleDownload(image: ReviewImage) {
    if (!image.url) {
      return;
    }
    setDownloading(image.fileName);
    try {
      await downloadFile(image.url, image.fileName);
    } finally {
      setDownloading(null);
    }
  }

  async function confirmRemove() {
    if (!deleteTarget?.checksumSha256 || !editable) {
      return;
    }
    await hideDocument(deleteTarget.checksumSha256);
    setDeleteTarget(null);
    if (openIndex != null) {
      setOpenIndex(null);
    }
  }

  async function handleDownloadAll() {
    if (downloadable.length === 0) {
      return;
    }
    setDownloading("all");
    try {
      await downloadAllFiles(
        downloadable.map((image) => ({
          url: image.url,
          fileName: image.fileName,
        })),
      );
    } finally {
      setDownloading(null);
    }
  }

  if (images.length === 0) {
    return <p className="text-sm text-ink-500">No images.</p>;
  }

  return (
    <>
      <ConfirmDeleteDialog
        open={deleteTarget != null}
        fileName={deleteTarget?.fileName ?? "this file"}
        pending={Boolean(
          deleteTarget?.checksumSha256 &&
          mediaBusy === deleteTarget.checksumSha256,
        )}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmRemove()}
      />
      <ul className={`grid gap-2 ${gridClassName}`}>
        {images.map((image, index) => {
          const busy = mediaBusy === image.checksumSha256;
          const canRemove = Boolean(image.checksumSha256 && editable);
          return (
            <li
              key={`${image.checksumSha256 ?? image.fileName}-${index}`}
              className="relative"
            >
              <button
                type="button"
                onClick={() => setOpenIndex(index)}
                className="group relative flex aspect-[4/3] w-full flex-col overflow-hidden rounded-lg border border-ink-200 bg-ink-100 text-left"
              >
                {image.url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={image.url}
                    alt={image.fileName}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="flex flex-1 items-center justify-center text-ink-500">
                    <ImageIcon className="size-8" />
                  </span>
                )}
                <span className="absolute inset-x-0 bottom-0 bg-white/95 px-2 py-1 text-[11px] leading-tight">
                  <span className="block truncate font-medium text-ink-800">
                    {image.fileName}
                  </span>
                  <span className="block truncate text-ink-500">
                    {image.label}
                  </span>
                </span>
              </button>
              <div className="absolute top-2 right-2 z-10 flex gap-1">
                {canRemove ? (
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Remove ${image.fileName}`}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setDeleteTarget(image);
                    }}
                    className="flex size-7 items-center justify-center rounded-md border border-error-200 bg-white text-error-700 shadow-sm hover:bg-danger-surface disabled:opacity-50"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                ) : null}
                {image.url ? (
                  <button
                    type="button"
                    disabled={downloading === image.fileName}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      void handleDownload(image);
                    }}
                    aria-label={`Download ${image.fileName}`}
                    className="flex size-7 items-center justify-center rounded-md border border-ink-300 bg-white text-ink-700 shadow-sm hover:bg-ink-50 disabled:opacity-50"
                  >
                    <Download className="size-3.5" />
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {downloadable.length > 0 ? (
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            disabled={downloading === "all"}
            onClick={() => void handleDownloadAll()}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-700 hover:text-ink-800 disabled:opacity-50"
          >
            <Download className="size-3.5" />
            {downloading === "all" ? "Downloading…" : "Download all"}
          </button>
        </div>
      ) : null}
      {openIndex != null
        ? createPortal(
            <ImageLightbox
              images={images}
              index={openIndex}
              editable={editable}
              mediaBusy={mediaBusy}
              onIndexChange={setOpenIndex}
              onClose={() => setOpenIndex(null)}
              onRemove={(image) => setDeleteTarget(image)}
              onDownload={handleDownload}
            />,
            document.body,
          )
        : null}
    </>
  );
}

type ImageLightboxProps = {
  images: ReviewImage[];
  index: number;
  editable: boolean;
  mediaBusy: string | null;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onRemove: (image: ReviewImage) => void;
  onDownload: (image: ReviewImage) => Promise<void>;
};

function ImageLightbox({
  images,
  index,
  editable,
  mediaBusy,
  onIndexChange,
  onClose,
  onRemove,
  onDownload,
}: ImageLightboxProps) {
  const current = images[index];
  const hasPrev = index > 0;
  const hasNext = index < images.length - 1;
  const [downloading, setDownloading] = useState(false);
  const canRemove = Boolean(current?.checksumSha256 && editable);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
      if (event.key === "ArrowLeft" && hasPrev) {
        onIndexChange(index - 1);
      }
      if (event.key === "ArrowRight" && hasNext) {
        onIndexChange(index + 1);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [hasNext, hasPrev, index, onClose, onIndexChange]);

  if (!current) {
    return null;
  }

  async function handleDownload() {
    setDownloading(true);
    try {
      await onDownload(current);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[80] bg-viewer-backdrop/95 p-4 sm:p-8"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="pointer-events-none mx-auto flex h-full w-full max-w-5xl flex-col"
        role="dialog"
        aria-modal="true"
        aria-label={`Image viewer: ${current.fileName}`}
      >
        <div className="pointer-events-auto flex items-start justify-between gap-4 text-white">
          <div className="min-w-0">
            <p className="truncate text-base font-semibold">
              {current.fileName}
            </p>
            <p className="text-sm text-white/60">
              {index + 1} of {images.length}
              {current.label ? ` · ${current.label}` : ""}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {current.url ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={downloading}
                className="border-ink-300 bg-white text-ink-800 hover:bg-ink-50 hover:text-ink-800"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleDownload();
                }}
              >
                <Download />
                {downloading ? "Downloading…" : "Download"}
              </Button>
            ) : null}
            {canRemove ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={mediaBusy === current.checksumSha256}
                className="border-error-200 bg-transparent text-error-300 hover:bg-danger-surface/10 hover:text-error-300"
                onClick={(e) => {
                  e.stopPropagation();
                  void onRemove(current);
                }}
              >
                <Trash2 />
                Remove
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Close image"
              className="border-white/40 bg-transparent text-white hover:bg-white/10 hover:text-white"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
            >
              <X />
            </Button>
          </div>
        </div>

        <div className="relative mt-6 flex min-h-0 flex-1 items-center">
          {hasPrev ? (
            <button
              type="button"
              aria-label="Previous image"
              onClick={(e) => {
                e.stopPropagation();
                onIndexChange(index - 1);
              }}
              className="pointer-events-auto absolute left-0 z-10 flex size-10 items-center justify-center rounded-full bg-viewer-control text-white shadow sm:-left-5"
            >
              <ChevronLeft className="size-5" />
            </button>
          ) : null}
          <div
            className="pointer-events-auto mx-12 flex h-full max-h-[min(70vh,680px)] w-full items-center justify-center overflow-hidden rounded-xl bg-ink-200"
            onClick={(e) => e.stopPropagation()}
          >
            {current.url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={current.url}
                alt={current.fileName}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <ImageIcon className="size-16 text-viewer-muted" />
            )}
          </div>
          {hasNext ? (
            <button
              type="button"
              aria-label="Next image"
              onClick={(e) => {
                e.stopPropagation();
                onIndexChange(index + 1);
              }}
              className="pointer-events-auto absolute right-0 z-10 flex size-10 items-center justify-center rounded-full bg-viewer-control text-white shadow sm:-right-5"
            >
              <ChevronRight className="size-5" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
