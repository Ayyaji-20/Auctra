import { describe, expect, it } from "vitest";
import {
  auctionDetailFromCase,
  auctionDetailFromCatalogue,
} from "@/features/record-detail/lib/auction-detail-model";
import type { CatalogueAuctionDetail } from "@/lib/api/types/catalogue";
import type { ReviewCaseDetail } from "@/lib/api/types/review";

function detail(overrides: Partial<ReviewCaseDetail> = {}): ReviewCaseDetail {
  return {
    reviewCase: {
      id: "case-1",
      reviewSubjectKey: "source:baanknet:sr:2987899",
      caseType: "CREATE",
      status: "OPEN",
      catalogueActionIntent: "CREATE",
      canonicalPropertyId: null,
      version: 1,
      openedAt: "2026-09-20T02:10:00.000Z",
      closedAt: null,
    },
    mergedDraft: {
      property: { title: "Individual House for sale in Hardoi" },
    },
    validationErrors: [],
    possibleMatches: [],
    images: [
      {
        fileName: "front.jpg",
        label: "Cover",
        url: "https://cdn.example/front.jpg",
      },
    ],
    ...overrides,
  };
}

describe("auctionDetailFromCase", () => {
  it("links to the property case and uses the cover image", () => {
    const model = auctionDetailFromCase(detail(), "Pending review");

    expect(model.propertyHref).toBe("/admin/properties/case/case-1");
    expect(model.propertyCoverUrl).toBe("https://cdn.example/front.jpg");
  });

  it("uses the catalogue property publicId when present", () => {
    const model = auctionDetailFromCase(
      detail({
        existingCatalogue: {
          property: { publicId: "prop-public", title: "House" },
        },
      }),
      "Pending review",
    );

    expect(model.propertyHref).toBe("/admin/properties/prop-public");
  });

  it("preserves the Bank actor independently of the group name", () => {
    const model = auctionDetailFromCase(
      detail({
        approval: {
          cycle: 1,
          submittedForApprovalAt: null,
          items: [
            {
              id: "step-1",
              cycle: 1,
              level: 1,
              groupId: "group-1",
              name: "Property data correctness",
              status: "APPROVED",
              decidedById: null,
              decidedByName: null,
              decidedAt: "2026-09-20T02:10:00.000Z",
              reasonNote: null,
            },
            {
              id: "step-2",
              cycle: 1,
              level: 2,
              groupId: "group-2",
              name: "Banking & finance",
              status: "APPROVED",
              decidedById: "user-1",
              decidedByName: "Rohan Shah",
              decidedAt: "2026-09-20T02:10:00.000Z",
              reasonNote: null,
            },
          ],
        },
      }),
      "Approved",
    );

    expect(model.approvalSteps[1]).toMatchObject({
      name: "Banking & finance",
      status: "APPROVED",
      decidedByName: "Rohan Shah",
    });
  });

  it("preserves the Legal actor when another step was approved first", () => {
    const model = auctionDetailFromCase(
      detail({
        approval: {
          cycle: 1,
          submittedForApprovalAt: null,
          items: [
            {
              id: "step-1",
              cycle: 1,
              level: 1,
              groupId: "group-1",
              name: "Property data correctness",
              status: "APPROVED",
              decidedById: null,
              decidedByName: null,
              decidedAt: "2026-09-20T02:10:00.000Z",
              reasonNote: null,
            },
            {
              id: "step-2",
              cycle: 1,
              level: 2,
              groupId: "group-2",
              name: "Legal review",
              status: "APPROVED",
              decidedById: "user-1",
              decidedByName: "Asha Mehta",
              decidedAt: "2026-09-20T02:10:00.000Z",
              reasonNote: null,
            },
          ],
        },
      }),
      "Approved",
    );

    expect(model.approvalSteps[1]).toMatchObject({
      name: "Legal review",
      status: "APPROVED",
      decidedByName: "Asha Mehta",
    });
  });

  it("maps contactName and contactPhone to authorisedOfficer and officerPhone", () => {
    const model = auctionDetailFromCase(
      detail({
        mergedDraft: {
          auction: {
            contactName: "MOUSAM MUSKAB",
            contactPhone: "7903428737",
          },
        },
      }),
      "Pending review",
    );

    expect(model.authorisedOfficer).toBe("MOUSAM MUSKAB");
    expect(model.officerPhone).toBe("7903428737");
  });

  it("preserves the Legal approver on catalogue approval steps", () => {
    const auction = {
      reference: "AUC-2026-00001",
      auctionId: "auction-1",
      publicId: "auc-2026-00001",
      propertyId: "prop-1",
      propertyPublicId: "prop-1",
      propertyTitle: "House",
      propertyReference: "PRP-1",
      status: "OPEN",
      updatedAt: "2026-10-08T12:00:00Z",
      propertySummary: {
        title: "House",
        addressLine: "House",
        websiteState: "PUBLISHED",
        publicUrl: null,
      },
      source: {
        sourceCode: "BAANKNET",
        sourceId: "source-1",
        sourceUrl: "https://example.com/listing",
        sourcePropertyId: "source-property-1",
        observedAt: "2026-09-20T02:10:00.000Z",
      },
      submittedAt: null,
      startsAt: null,
      endsAt: null,
      reserveAmount: null,
      currency: null,
      emdAmount: null,
      emdStartsAt: null,
      emdDeadlineAt: null,
      inspectionAt: null,
      inspectionEndsAt: null,
      bankName: null,
      bankBranch: null,
      platform: null,
      platformUrl: null,
      possessionStatus: null,
      authorisedOfficer: null,
      officerPhone: null,
      risks: null,
      dueDiligenceSummary: null,
      city: null,
      siblingAuctions: [],
      overallApproval: { completed: 1, total: 1 },
      approvalSteps: [
        {
          name: "Legal",
          status: "APPROVED",
          decidedAt: "2026-09-20T02:10:00.000Z",
          decidedByName: "Asha Mehta",
        },
      ],
    } satisfies CatalogueAuctionDetail;

    const model = auctionDetailFromCatalogue(auction, "Approved");

    expect(model.approvalSteps[0]).toMatchObject({
      name: "Legal",
      status: "APPROVED",
      decidedByName: "Asha Mehta",
    });
  });

  it("filters out previous cycles and deduplicates steps when multiple change request cycles exist", () => {
    const model = auctionDetailFromCase(
      detail({
        approval: {
          cycle: 4,
          submittedForApprovalAt: "2026-10-13T10:00:00.000Z",
          items: [
            // Cycle 1 (cancelled)
            { id: "s1", cycle: 1, level: 1, groupId: "g1", name: "Bank", status: "CANCELLED", decidedById: null, decidedByName: null, decidedAt: null, reasonNote: null },
            { id: "s2", cycle: 1, level: 2, groupId: "g2", name: "Finance", status: "CANCELLED", decidedById: null, decidedByName: null, decidedAt: null, reasonNote: null },
            // Cycle 2 (cancelled)
            { id: "s3", cycle: 2, level: 1, groupId: "g1", name: "Bank", status: "CANCELLED", decidedById: null, decidedByName: null, decidedAt: null, reasonNote: null },
            { id: "s4", cycle: 2, level: 2, groupId: "g2", name: "Finance", status: "CANCELLED", decidedById: null, decidedByName: null, decidedAt: null, reasonNote: null },
            // Cycle 3 (cancelled)
            { id: "s5", cycle: 3, level: 1, groupId: "g1", name: "Bank", status: "CANCELLED", decidedById: null, decidedByName: null, decidedAt: null, reasonNote: null },
            { id: "s6", cycle: 3, level: 2, groupId: "g2", name: "Finance", status: "CANCELLED", decidedById: null, decidedByName: null, decidedAt: null, reasonNote: null },
            // Cycle 4 (active)
            { id: "s7", cycle: 4, level: 1, groupId: "g1", name: "Bank", status: "PENDING", decidedById: null, decidedByName: null, decidedAt: null, reasonNote: null },
            { id: "s8", cycle: 4, level: 2, groupId: "g2", name: "Finance", status: "PENDING", decidedById: null, decidedByName: null, decidedAt: null, reasonNote: null },
          ],
        },
      }),
      "Pending approval",
    );

    expect(model.approvalSteps).toHaveLength(2);
    expect(model.approvalTotal).toBe(2);
    expect(model.approvalCompleted).toBe(0);
    expect(model.approvalSteps.map((s) => s.name)).toEqual(["Bank", "Finance"]);
  });
});