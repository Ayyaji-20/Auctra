import { describe, expect, it } from "vitest";
import {
  groupSubjectDocuments,
  isReviewPdf,
  reviewPdfDocuments,
} from "@/lib/documents";
import type { ApprovalDocumentPreview } from "@/lib/api/types/review";

function doc(
  overrides: Partial<ApprovalDocumentPreview>,
): ApprovalDocumentPreview {
  return {
    originalFilename: "file.bin",
    mimeType: "",
    ...overrides,
  };
}

describe("review pdf documents", () => {
  it("keeps pdfs and drops property images", () => {
    const documents = [
      doc({ originalFilename: "notice.pdf", mimeType: "application/pdf" }),
      doc({ originalFilename: "655258.png", mimeType: "image/png" }),
      doc({ originalFilename: "plan.PDF", mimeType: "" }),
      doc({ originalFilename: "photo.jpg", mimeType: "" }),
    ];

    expect(
      reviewPdfDocuments(documents).map((item) => item.originalFilename),
    ).toEqual(["notice.pdf", "plan.PDF"]);
    expect(isReviewPdf(documents[1]!)).toBe(false);
  });
  it("keeps non-photo document images in documents", () => {
    const documents = [
      doc({
        documentType: "NOTICE",
        originalFilename: "notice-scan.jpg",
        mimeType: "image/jpeg",
      }),
      doc({
        documentType: "PHOTO",
        originalFilename: "house.jpg",
        mimeType: "image/jpeg",
      }),
    ];

    expect(
      reviewPdfDocuments(documents).map((item) => item.originalFilename),
    ).toEqual(["notice-scan.jpg"]);
    expect(isReviewPdf(documents[0]!)).toBe(true);
    expect(isReviewPdf(documents[1]!)).toBe(false);
  });
});

const propertyReference = {
  subjectScope: "PROPERTY" as const,
  sourceDocumentId: "property-doc",
  sourceUrl: "https://example.com/property.pdf",
};
const auctionReference = {
  subjectScope: "AUCTION" as const,
  sourceAuctionId: "auction-1",
  sourceDocumentId: "auction-doc",
  sourceUrl: "https://example.com/auction.pdf",
};

describe("shared document cards", () => {
  it("shows shared content once in each applicable card", () => {
    const shared = doc({
      checksumSha256: "shared",
      originalFilename: "shared.pdf",
    });
    const grouped = groupSubjectDocuments(
      [
        { ...shared, sourceReferences: [propertyReference] },
        { ...shared, sourceReferences: [auctionReference] },
        { ...shared, sourceReferences: [auctionReference] },
      ],
      "auction-1",
    );
    expect(grouped.property).toHaveLength(1);
    expect(grouped.auction).toHaveLength(1);
    expect(grouped.property[0]).toBe(grouped.auction[0]);
    expect(
      groupSubjectDocuments(
        [
          {
            ...shared,
            sourceReferences: [propertyReference, auctionReference],
          },
        ],
        "other-auction",
      ).auction,
    ).toEqual([]);
  });

  it("uses explicit scope over an older unscoped duplicate while preserving legacy-only files", () => {
    const legacy = doc({ checksumSha256: "shared" });
    const grouped = groupSubjectDocuments([
      legacy,
      { ...legacy, sourceReferences: [auctionReference] },
    ]);
    expect(grouped.property).toEqual([]);
    expect(grouped.auction).toHaveLength(1);
    expect(groupSubjectDocuments([legacy]).property).toEqual([legacy]);
  });
});
