import { describe, expect, it } from "vitest";
import {
  correctionsFromDraft,
  draftFromRecord,
  EMPTY_DRAFT,
  missingRequiredFields,
} from "@/features/review/lib/draft";
import { changesBetween } from "@/features/review/lib/changes";
import { groupSubjectDocuments } from "@/lib/documents";
import type { ApprovalDocumentPreview } from "@/lib/api/types/review";

describe("auction enrichment drafts", () => {
  it("preserves loan No, zero minutes and separate officer fields on save", () => {
    const draft = draftFromRecord({
      property: { isLoanAvailable: false },
      auction: {
        generalOfficerName: "Officer name",
        generalOfficerDesignation: "Manager",
        incrementPrice: { amount: "10000.00", currency: "INR" },
        incrementPriceDuringExtension: { amount: "5000.00", currency: "INR" },
        extensionTriggerWindowMinutes: 0,
        extensionDurationMinutes: 10,
      },
    });
    expect(draft.isLoanAvailable).toBe("false");
    expect(draft.extensionTriggerWindowMinutes).toBe("0");
    const patch = correctionsFromDraft(draft, EMPTY_DRAFT);
    expect(patch.property.isLoanAvailable).toBe(false);
    expect(patch.auction).toMatchObject({
      generalOfficerName: "Officer name",
      generalOfficerDesignation: "Manager",
      incrementPrice: { amount: "10000.00", currency: "INR" },
      extensionTriggerWindowMinutes: 0,
      extensionDurationMinutes: 10,
    });
    expect(correctionsFromDraft(draft, draft).auction).not.toHaveProperty(
      "incrementPrice",
    );
  });

  it("keeps unknown loan availability distinct from No and allows clearing", () => {
    const known = draftFromRecord({ property: { isLoanAvailable: false } });
    const unknown = draftFromRecord({ property: {} });
    expect(unknown.isLoanAvailable).toBe("");
    expect(
      correctionsFromDraft(unknown, known).property.isLoanAvailable,
    ).toBeNull();
  });

  it.each(["-1", "1.5", "Infinity", "2147483648"])(
    "rejects invalid extension minutes %s",
    (value) => {
      const draft = { ...EMPTY_DRAFT, extensionDurationMinutes: value };
      expect(
        missingRequiredFields(draft).extensionDurationMinutes,
      ).toBeTruthy();
      expect(() => correctionsFromDraft(draft, EMPTY_DRAFT)).toThrow(
        /whole number/,
      );
    },
  );

  it("reports new fields in update comparisons", () => {
    const changes = changesBetween([
      { path: "property.isLoanAvailable", catalogueValue: true, value: false },
      {
        path: "auction.incrementPrice.amount",
        catalogueValue: "10000.00",
        value: "12000.00",
      },
    ]);
    expect(changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: "isLoanAvailable",
          previous: "Yes",
          current: "No",
        }),
        expect.objectContaining({
          field: "incrementAmount",
          label: "Increment price",
        }),
      ]),
    );
  });
});

describe("subject document cards", () => {
  const property: ApprovalDocumentPreview = {
    checksumSha256: "property",
    originalFilename: "same.pdf",
    sourceReferences: [
      {
        subjectScope: "PROPERTY",
        sourceDocumentId: "p1",
        sourceUrl: "https://example.invalid/p.pdf",
      },
    ],
  };
  const auction: ApprovalDocumentPreview = {
    checksumSha256: "auction",
    originalFilename: "same.pdf",
    sourceReferences: [
      {
        subjectScope: "AUCTION",
        sourceDocumentId: "a1",
        sourceAuctionId: "368955",
        sourceUrl: "https://example.invalid/a.pdf",
      },
    ],
  };

  it("separates PDFs by provenance, not filename", () => {
    expect(groupSubjectDocuments([property, auction])).toEqual({
      property: [property],
      auction: [auction],
    });
  });

  it("shows shared bytes once in each card that references them", () => {
    const result = groupSubjectDocuments([
      property,
      { ...auction, checksumSha256: property.checksumSha256 },
    ]);
    expect(result.property).toHaveLength(1);
    expect(result.auction).toHaveLength(1);
    expect(result.property[0]?.sourceReferences).toHaveLength(2);
  });

  it("keeps unscoped legacy files under property documents only", () => {
    const legacy = { checksumSha256: "legacy", originalFilename: "legacy.pdf" };
    const result = groupSubjectDocuments([legacy, auction]);
    expect(result.property).toEqual([legacy]);
    expect(result.auction).toEqual([auction]);
  });

  it("excludes PDFs belonging to a different event from an auction detail", () => {
    expect(groupSubjectDocuments([property, auction], "another-event")).toEqual(
      { property: [property], auction: [] },
    );
  });
});
