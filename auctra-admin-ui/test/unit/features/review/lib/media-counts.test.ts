import { describe, expect, it } from "vitest";
import {
  formatMediaManageLabel,
  reviewCaseMediaCounts,
} from "@/features/review/lib/media-counts";

describe("reviewCaseMediaCounts", () => {
  it("counts images and PDFs separately without double-counting", () => {
    const counts = reviewCaseMediaCounts({
      images: [{ fileName: "a.jpg", label: "Scraped" }],
      documents: [
        {
          checksumSha256: "1",
          mimeType: "image/jpeg",
          originalFilename: "a.jpg",
          fileName: "a.jpg",
        },
        {
          checksumSha256: "2",
          mimeType: "image/jpeg",
          originalFilename: "b.jpg",
          fileName: "b.jpg",
        },
        {
          checksumSha256: "3",
          mimeType: "application/pdf",
          originalFilename: "notice.pdf",
          fileName: "notice.pdf",
        },
        {
          checksumSha256: "4",
          mimeType: "application/pdf",
          originalFilename: "terms.pdf",
          fileName: "terms.pdf",
        },
      ],
    });
    expect(counts.imageCount).toBe(2);
    expect(counts.documentCount).toBe(2);
    expect(counts.mediaCount).toBe(4);
  });

  it("counts non-PHOTO image files under documents rather than images", () => {
    const counts = reviewCaseMediaCounts({
      images: [],
      documents: [
        {
          checksumSha256: "1",
          documentType: "PHOTO",
          mimeType: "image/jpeg",
          originalFilename: "house.jpg",
        },
        {
          checksumSha256: "2",
          documentType: "NOTICE",
          mimeType: "image/png",
          originalFilename: "notice-page.png",
        },
      ],
    });
    expect(counts.imageCount).toBe(1);
    expect(counts.documentCount).toBe(1);
    expect(counts.mediaCount).toBe(2);
  });
});

describe("formatMediaManageLabel", () => {
  it("formats singular and plural labels", () => {
    expect(formatMediaManageLabel(4, 3)).toBe("4 images, 3 documents");
    expect(formatMediaManageLabel(1, 1)).toBe("1 image, 1 document");
  });
});
