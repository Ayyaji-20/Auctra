"use client";

import { Download, Eye } from "lucide-react";
import type { CatalogueAssetPreview } from "@/lib/api/types/catalogue";
import { groupSubjectDocuments } from "@/lib/documents";
import { downloadFile } from "@/lib/download";

export function CatalogueDocumentCards({
  documents,
  auctionId,
  only,
}: {
  documents: CatalogueAssetPreview[];
  auctionId?: string | null;
  /** "auction" hides the property card, for auction screens. */
  only?: "auction";
}) {
  const grouped = groupSubjectDocuments(documents, auctionId);
  return (
    <>
      {only === "auction" ? null : (
        <DocumentCard title="Property documents" documents={grouped.property} />
      )}
      {grouped.auction.length > 0 ? (
        <DocumentCard title="Auction documents" documents={grouped.auction} />
      ) : null}
    </>
  );
}

function DocumentCard({
  title,
  documents,
}: {
  title: string;
  documents: CatalogueAssetPreview[];
}) {
  return (
    <section className="min-w-0 rounded-xl border border-ink-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-ink-800">
        {title} ({documents.length})
      </h2>
      <ul className="mt-3 grid gap-2">
        {documents.length === 0 ? (
          <li className="text-sm text-ink-500">No documents.</li>
        ) : (
          documents.map((doc, index) => (
            <li
              key={doc.checksumSha256 || doc.url || index}
              className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-ink-200 px-3 py-2"
            >
              <span className="truncate text-sm font-medium text-ink-800">
                {doc.fileName || "Document"}
              </span>
              {doc.url ? (
                <div className="flex shrink-0 items-center gap-1">
                  <a
                    href={doc.url}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-md p-1.5 text-ink-500 hover:bg-ink-50"
                    aria-label={`View ${doc.fileName}`}
                  >
                    <Eye className="size-4" />
                  </a>
                  <button
                    type="button"
                    onClick={() => void downloadFile(doc.url!, doc.fileName)}
                    className="rounded-md p-1.5 text-ink-500 hover:bg-ink-50"
                    aria-label={`Download ${doc.fileName}`}
                  >
                    <Download className="size-4" />
                  </button>
                </div>
              ) : null}
            </li>
          ))
        )}
      </ul>
    </section>
  );
}
