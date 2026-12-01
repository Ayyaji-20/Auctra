import { describe, expect, it } from "vitest";
import { publicationActions } from "@/features/properties/lib/publication-actions";

describe("publication actions", () => {
  it("follows the publishing status", () => {
    expect(publicationActions("READY", "NOT_PUBLISHED")).toEqual({
      canPublish: true,
      canRepublish: false,
      canUnpublish: false,
      canArchive: true,
    });
    expect(publicationActions("PUBLISHED", "PUBLISHED")).toMatchObject({
      canPublish: false,
      canUnpublish: true,
      canArchive: true,
    });
    expect(publicationActions("UNPUBLISHED", "REMOVED")).toMatchObject({
      canRepublish: true,
      canArchive: true,
    });
    expect(publicationActions("ARCHIVED", "REMOVED")).toEqual({
      canPublish: false,
      canRepublish: false,
      canUnpublish: false,
      canArchive: false,
    });
  });

  it("falls back to the website state for older records", () => {
    expect(publicationActions(undefined, "NOT_PUBLISHED")).toMatchObject({
      canPublish: true,
      canArchive: true,
    });
    expect(publicationActions(undefined, "REMOVED")).toMatchObject({
      canUnpublish: false,
      canArchive: false,
    });
  });
});
