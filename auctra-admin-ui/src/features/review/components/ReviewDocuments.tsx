"use client";

import { useState } from "react";
import { Download, Eye, FileText, Trash2 } from "lucide-react";
import { ConfirmDeleteDialog } from "@/features/review/components/ConfirmDeleteDialog";
import { MediaUploadButton } from "@/features/review/components/MediaUploadButton";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import type { ApprovalDocumentPreview } from "@/lib/api/types/review";
import { downloadFile } from "@/lib/download";
import { formatBytes } from "@/features/review/lib/format";
import {
  groupSubjectDocuments,
  reviewPdfDocuments,
} from "@/lib/documents";

type ReviewDocumentsProps = {
  documents: ApprovalDocumentPreview[];
};

/** Documents list from GET /reviewCases/:id — view, download, and soft-remove. */
export function ReviewDocuments({ documents }: ReviewDocumentsProps) {
  const grouped = groupSubjectDocuments(reviewPdfDocuments(documents));
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <ReviewDocumentCard
        documents={grouped.property}
        title="Property documents"
        allowUpload
      />
      {grouped.auction.length > 0 ? (
        <ReviewDocumentCard
          documents={grouped.auction}
          title="Auction documents"
        />
      ) : null}
    </div>
  );
}

export function ReviewDocumentCard({
  documents,
  title,
  allowUpload = false,
  readOnly = false,
}: ReviewDocumentsProps & {
  title: string;
  allowUpload?: boolean;
  readOnly?: boolean;
}) {
  const { disabled, mediaBusy, hideDocument } = useReviewDraft();
  const pdfs = reviewPdfDocuments(documents);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<ApprovalDocumentPreview | null>(null);
  const editable = !disabled && !readOnly;

  async function handleDownload(doc: ApprovalDocumentPreview) {
    if (!doc.url) {
      return;
    }
    const name = doc.originalFilename ?? doc.fileName ?? "Document";
    const key = doc.checksumSha256 || name;
    setBusyKey(key);
    try {
      await downloadFile(doc.url, name);
    } finally {
      setBusyKey(null);
    }
  }

  async function confirmRemove() {
    if (!deleteTarget?.checksumSha256 || !editable) {
      return;
    }
    await hideDocument(deleteTarget.checksumSha256);
    setDeleteTarget(null);
  }

  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-ink-200 bg-white p-4">
      <ConfirmDeleteDialog
        open={deleteTarget != null}
        fileName={
          deleteTarget?.originalFilename ??
          deleteTarget?.fileName ??
          "this file"
        }
        pending={Boolean(
          deleteTarget?.checksumSha256 &&
          mediaBusy === deleteTarget.checksumSha256,
        )}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmRemove()}
      />
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink-800">
          {title} ({pdfs.length})
        </h3>
        <div className="flex shrink-0 items-center gap-2">
          {!readOnly && allowUpload ? (
            <MediaUploadButton
              assetKind="DOCUMENT"
              accept="application/pdf,image/jpeg,image/png,image/webp"
            />
          ) : null}
        </div>
      </div>
      <ul className="mt-3 grid min-w-0 gap-2">
        {pdfs.length === 0 ? (
          <li className="text-sm text-ink-500">No documents.</li>
        ) : (
          pdfs.map((doc) => {
            const name = doc.originalFilename ?? doc.fileName ?? "Document";
            const size = formatBytes(doc.byteSize);
            const key = doc.checksumSha256 || name;
            const removing = mediaBusy === doc.checksumSha256;
            const canRemove = Boolean(doc.checksumSha256 && editable);
            return (
              <li
                key={key}
                className="flex min-w-0 items-center gap-2 rounded-lg border border-ink-200 px-2.5 py-2 sm:gap-3 sm:px-3"
              >
                <FileText className="size-4 shrink-0 text-error-700" />
                <div className="min-w-0 flex-1 overflow-hidden">
                  <p className="truncate text-sm font-medium text-ink-800">
                    {name}
                  </p>
                  <p className="truncate text-xs text-ink-500">
                    {[doc.sourceLabel ?? "Scraped", size]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <div className="flex shrink-0 items-center">
                  {doc.url ? (
                    <>
                      <a
                        href={doc.url}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-md p-1.5 text-ink-500 hover:bg-ink-50 hover:text-ink-800"
                        aria-label={`View ${name}`}
                      >
                        <Eye className="size-4" />
                      </a>
                      <button
                        type="button"
                        disabled={busyKey === key}
                        onClick={() => void handleDownload(doc)}
                        className="rounded-md p-1.5 text-ink-500 hover:bg-ink-50 hover:text-ink-800 disabled:opacity-50"
                        aria-label={`Download ${name}`}
                      >
                        <Download className="size-4" />
                      </button>
                    </>
                  ) : null}
                  {canRemove ? (
                    <button
                      type="button"
                      disabled={removing}
                      onClick={() => setDeleteTarget(doc)}
                      className="rounded-md p-1.5 text-error-700 hover:bg-danger-surface disabled:opacity-50"
                      aria-label={`Remove ${name}`}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })
        )}
      </ul>
    </section>
  );
}
