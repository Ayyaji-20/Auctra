import type {
  ApprovalDocumentPreview,
  DocumentSourceReference,
} from "@/lib/api/types/review";

function fileNameOf(doc: ApprovalDocumentPreview) {
  return (doc.originalFilename ?? doc.fileName ?? "").trim().toLowerCase();
}

function docTypeOf(doc: { documentType?: string; kind?: string }) {
  return (doc.documentType ?? doc.kind ?? "").trim().toUpperCase();
}

/** True when an asset represents a property photo rather than a document. */
export function isPhotoAsset(doc: {
  documentType?: string;
  kind?: string;
  mimeType?: string;
  originalFilename?: string;
  fileName?: string;
}) {
  const docType = docTypeOf(doc);
  if (docType) {
    return docType === "PHOTO";
  }
  const mime = (doc.mimeType ?? "").trim().toLowerCase();
  const name = fileNameOf(doc);
  return (
    mime.startsWith("image/") ||
    name.endsWith(".jpg") ||
    name.endsWith(".jpeg") ||
    name.endsWith(".png") ||
    name.endsWith(".webp")
  );
}

/** Documents panel shows non-photo documents (PDFs and scanned notice images). */
export function isReviewPdf(doc: ApprovalDocumentPreview) {
  const docType = docTypeOf(doc);
  if (docType) {
    return docType !== "PHOTO";
  }
  const mime = (doc.mimeType ?? "").trim().toLowerCase();
  const name = fileNameOf(doc);
  if (mime.startsWith("image/")) {
    return false;
  }
  return mime === "application/pdf" || name.endsWith(".pdf");
}

export function reviewPdfDocuments(documents: ApprovalDocumentPreview[]) {
  return documents.filter(isReviewPdf);
}

type ScopedDocument = {
  sourceReferences?: DocumentSourceReference[] | null;
  checksumSha256?: string;
  url?: string | null;
};

export function groupSubjectDocuments<T extends ScopedDocument>(
  documents: T[],
  auctionId?: string | null,
) {
  const unique = new Map<string, T>();
  documents.forEach((document, index) => {
    const key = document.checksumSha256 || document.url || `document-${index}`;
    const previous = unique.get(key);
    unique.set(
      key,
      previous
        ? {
            ...previous,
            sourceReferences: [
              ...(previous.sourceReferences ?? []),
              ...(document.sourceReferences ?? []),
            ],
          }
        : document,
    );
  });
  const property: T[] = [];
  const auction: T[] = [];
  for (const document of unique.values()) {
    const references = document.sourceReferences ?? [];
    if (
      !references.length ||
      references.some((reference) => reference.subjectScope === "PROPERTY")
    ) {
      property.push(document);
    }
    if (
      references.some(
        (reference) =>
          reference.subjectScope === "AUCTION" &&
          (!auctionId || reference.sourceAuctionId === auctionId),
      )
    ) {
      auction.push(document);
    }
  }
  return { property, auction };
}
