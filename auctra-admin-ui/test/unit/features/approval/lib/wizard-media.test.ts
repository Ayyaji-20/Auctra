import { describe, expect, it } from "vitest";
import {
  eligibleGroupId,
  isPhotoDocument,
  propertyPhotos,
} from "@/features/approval/lib/wizard-media";
import type { ReviewCaseApprovalWorkspace } from "@/lib/api/types/approval";

function workspace(parts: {
  images?: Array<{ fileName: string; url?: string; checksumSha256?: string }>;
  property?: Array<Record<string, string>>;
  unassigned?: Array<Record<string, string>>;
  auction?: Array<Record<string, string>>;
  eligibleGroupIds?: string[];
}) {
  return {
    images: parts.images ?? [],
    workspace: {
      documents: {
        property: parts.property ?? [],
        unassigned: parts.unassigned ?? [],
        auction: parts.auction ?? [],
      },
      signoffs: { eligibleGroupIds: parts.eligibleGroupIds ?? [] },
    },
  } as unknown as ReviewCaseApprovalWorkspace;
}

describe("approval wizard media", () => {
  it("recognises photos by mime type, document type or extension", () => {
    expect(isPhotoDocument({ mimeType: "image/png" })).toBe(true);
    expect(isPhotoDocument({ documentType: "photo" })).toBe(true);
    expect(isPhotoDocument({ originalFilename: "Front.JPEG" })).toBe(true);
    expect(isPhotoDocument({ documentType: "NOTICE", mimeType: "image/jpeg", originalFilename: "notice.jpg" })).toBe(false);
    expect(isPhotoDocument({ mimeType: "application/pdf", originalFilename: "notice.pdf" })).toBe(false);
  });

  it("collects property and unassigned photos once, never auction documents", () => {
    const photos = propertyPhotos(
      workspace({
        images: [{ fileName: "a.jpg", checksumSha256: "x" }],
        property: [
          { originalFilename: "a-copy.jpg", checksumSha256: "x", mimeType: "image/jpeg" },
          { originalFilename: "b.png", checksumSha256: "y", mimeType: "image/png" },
          { originalFilename: "deed.pdf", checksumSha256: "z", mimeType: "application/pdf" },
        ],
        auction: [{ originalFilename: "c.jpg", checksumSha256: "w", mimeType: "image/jpeg" }],
      }),
    );
    expect(photos.map((photo) => photo.fileName)).toEqual(["a.jpg", "b.png"]);
  });

  it("signs off as one of my eligible groups, or the first for a super admin", () => {
    const ws = workspace({ eligibleGroupIds: ["finance", "legal"] });
    expect(eligibleGroupId(ws, ["legal"], false)).toBe("legal");
    expect(eligibleGroupId(ws, ["other"], false)).toBeUndefined();
    expect(eligibleGroupId(ws, [], true)).toBe("finance");
  });
});
