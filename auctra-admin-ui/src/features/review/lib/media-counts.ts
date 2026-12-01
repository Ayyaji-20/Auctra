import type { ReviewCaseDetail } from "@/lib/api/types/review";
import { isPhotoAsset, reviewPdfDocuments } from "@/lib/documents";

/** Images + documents without double-counting photos in `documents`. */
export function reviewCaseMediaCounts(
  detail: Pick<ReviewCaseDetail, "images" | "documents">,
) {
  const documents = detail.documents ?? [];
  const imageDocs = documents.filter(isPhotoAsset);
  const docs = reviewPdfDocuments(documents);
  const imageCount =
    imageDocs.length > 0 ? imageDocs.length : (detail.images?.length ?? 0);
  const documentCount = docs.length;
  return {
    imageCount,
    documentCount,
    mediaCount: imageCount + documentCount,
  };
}

export function formatMediaManageLabel(imageCount: number, documentCount: number) {
  return `${imageCount} image${imageCount === 1 ? "" : "s"}, ${documentCount} document${documentCount === 1 ? "" : "s"}`;
}
