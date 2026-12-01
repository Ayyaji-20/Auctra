import { describe, expect, it } from "vitest";
import { propertyCaseTitle } from "@/features/properties/components/PropertyCaseHeader";
import type { ReviewCaseDetail } from "@/lib/api/types/review";

function detail(): ReviewCaseDetail {
  return {
    reviewCase: {
      id: "case-1",
      reviewSubjectKey: "source:baanknet:sr:298789",
      caseType: "CREATE",
      status: "REJECTED",
      catalogueActionIntent: "CREATE",
      canonicalPropertyId: null,
      version: 1,
      openedAt: "2026-09-20T02:10:00.000Z",
      closedAt: null,
    },
    mergedDraft: {},
    validationErrors: [],
    possibleMatches: [],
    existingCatalogue: {
      property: {
        publicId: "prop-public",
        title: "3 BHK apartment in Kothrud",
      },
    },
  };
}

describe("propertyCaseTitle", () => {
  it("uses the existing catalogue title for a rejected property case", () => {
    expect(propertyCaseTitle(detail())).toBe("3 BHK apartment in Kothrud");
  });

  it("prefers the merged draft title when both sources are available", () => {
    const caseDetail = detail();
    caseDetail.mergedDraft.property = {
      title: "Corrected property title",
    };

    expect(propertyCaseTitle(caseDetail)).toBe("Corrected property title");
  });
});
