import { describe, expect, it } from "vitest";
import {
  checkBadges,
  formatArea,
  formatBytes,
  countBlockingIssues,
  fieldForPath,
  issueSeverity,
  latestRunAt,
  recordCodeFromSubjectKey,
  recordCodeLabel,
} from "@/features/review/lib/format";
import type { ReviewQueueItem } from "@/lib/api/types/review";

describe("latestRunAt", () => {
  it("uses the latest crawl when a later run arrived after the case opened", () => {
    expect(
      latestRunAt({
        openedAt: "2026-10-13T11:54:00.000Z",
        primaryObservedAt: "2026-10-14T12:16:17.666Z",
      }),
    ).toBe("2026-10-14T12:16:17.666Z");
  });

  it("uses when the case opened when the crawl run started earlier", () => {
    expect(
      latestRunAt({
        openedAt: "2026-10-15T12:28:41.926Z",
        primaryObservedAt: "2026-10-14T13:34:00.000Z",
      }),
    ).toBe("2026-10-15T12:28:41.926Z");
  });

  it("falls back to when the case opened", () => {
    expect(
      latestRunAt({
        openedAt: "2026-10-13T11:54:00.000Z",
        primaryObservedAt: null,
      }),
    ).toBe("2026-10-13T11:54:00.000Z");
  });
});

describe("recordCodeFromSubjectKey", () => {
  it("uses the last segment of a source key", () => {
    expect(recordCodeFromSubjectKey("source:baanknet:sr:STG-209331")).toBe(
      "STG-209331",
    );
  });
});

describe("recordCodeLabel", () => {
  const base: ReviewQueueItem = {
    reviewCaseId: "case-1",
    reviewSubjectKey: "source:baanknet:sr:251759",
    caseType: "CREATE",
    status: "OPEN",
    catalogueActionIntent: "CREATE",
    canonicalPropertyId: null,
    version: 1,
    openedAt: "2026-09-20T02:10:00.000Z",
    contributionCount: 1,
    queuedContributionCount: 1,
    hasConflicts: false,
    primarySourceCode: "BAANKNET",
    primaryObservedAt: "2026-09-20T02:10:00.000Z",
    sourceRecordId: "251759",
  };

  it("prefers reviewReference over sourceRecordId", () => {
    expect(
      recordCodeLabel({ ...base, reviewReference: "REV-001320" }),
    ).toBe("REV-001320");
  });

  it("uses subject-key tail when reviewReference is missing", () => {
    expect(recordCodeLabel(base)).toBe("251759");
  });
});

describe("issueSeverity", () => {
  it("maps missing/required codes to blocking", () => {
    expect(issueSeverity("MISSING_REQUIRED_FIELD")).toBe("blocking");
  });

  it("maps other codes to warning", () => {
    expect(issueSeverity("INVALID_MONEY_FORMAT")).toBe("warning");
  });
});

describe("countBlockingIssues", () => {
  it("counts only blocking validation codes", () => {
    expect(
      countBlockingIssues([
        { code: "MISSING_REQUIRED_FIELD" },
        { code: "INVALID_MONEY_FORMAT" },
      ]),
    ).toBe(1);
  });
});

describe("review issue field mapping", () => {
  it("maps validation paths to their review form fields", () => {
    expect(fieldForPath("property.type")).toBe("propertyType");
    expect(fieldForPath("address.city")).toBe("city");
    expect(fieldForPath("auction.status")).toBe("auctionStatus");
    expect(fieldForPath("auction.startsAt")).toBe("auctionStartsAt");
  });
});

describe("formatArea", () => {
  it("joins value and unit", () => {
    expect(formatArea({ value: "1180", unit: "SQ_FT" })).toBe("1180 SQ_FT");
  });
});

describe("formatBytes", () => {
  it("formats kilobytes", () => {
    expect(formatBytes("4096")).toBe("4 KB");
  });
});

describe("checkBadges", () => {
  it("shows Update and Re-check before the checks", () => {
    const item = {
      caseType: "UPDATE",
      recrawlReset: true,
      hasPossibleDuplicate: false,
    } as ReviewQueueItem;
    expect(checkBadges(item).map((badge) => badge.label)).toEqual([
      "Update",
      "Re-check",
      "Clean",
    ]);
  });

  it("adds nothing for new properties", () => {
    const item = { caseType: "CREATE" } as ReviewQueueItem;
    expect(checkBadges(item).map((badge) => badge.label)).toEqual(["Clean"]);
  });
});
