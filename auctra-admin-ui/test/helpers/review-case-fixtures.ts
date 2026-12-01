import type { ReviewCaseDetail } from "@/lib/api/types/review";

/** Review-case detail used by approval tests (moved from src/lib/api/fixtures). */
export const reviewCaseDetailFixtures: Record<string, ReviewCaseDetail> = {
  "11111111-1111-4111-8111-111111111111": {
    reviewCase: {
      id: "11111111-1111-4111-8111-111111111111",
      reviewReference: "REV-000001",
      reviewSubjectKey: "source:baanknet:sr:STG-209331",
      caseType: "CREATE",
      status: "OPEN",
      catalogueActionIntent: "CREATE",
      canonicalPropertyId: null,
      version: 1,
      openedAt: "2026-09-20T02:10:00.000Z",
      closedAt: null,
    },
    mergedDraft: {
      property: {
        propertyType: "RESIDENTIAL_APARTMENT",
        title: "3 BHK apartment, Kothrud",
        description:
          "3 BHK flat on the 4th floor, carpet area 1,180 sq ft, with one covered parking.",
        address: {
          line1: "Flat 402, 4th floor, Paud Road",
          locality: "Kothrud",
          city: "Pune",
          state: "Maharashtra",
          postalCode: "411038",
        },
        area: { value: "1180", unit: "SQFT" },
        latitude: "18.5074",
        longitude: "73.8077",
      },
      auction: {
        bankName: "State Bank of India",
        bankBranch: "Kothrud branch",
        reservePrice: { amount: "8200000", currency: "INR" },
        emdAmount: { amount: "820000", currency: "INR" },
        auctionStartsAt: "2026-09-24T11:00:00.000Z",
        auctionEndsAt: "2026-09-24T16:00:00.000Z",
        emdDeadlineAt: "2026-09-23T17:00:00.000Z",
        inspectionAt: "2026-09-22T11:00:00.000Z",
      },
    },
    validationErrors: [
      {
        code: "RESERVE_MISREAD",
        path: "auction.reservePrice",
        message: "Reserve price equals EMD amount — likely misread.",
      },
      {
        code: "EMD_DEADLINE_MISSING",
        path: "auction.emdDeadlineAt",
        message: "EMD deadline is missing.",
      },
    ],
    possibleMatches: [
      { propertyId: "PROP-000456", title: "Possible duplicate of PROP-000456" },
    ],
    documents: [
      { fileName: "E-auction sale notice.pdf", kind: "NOTICE" },
      { fileName: "Possession notice.pdf", kind: "POSSESSION" },
      { fileName: "Site plan.pdf", kind: "PLAN" },
    ],
    images: [
      { fileName: "front-elevation.jpg", label: "Cover" },
      { fileName: "living-room.jpg", label: "Interior" },
      { fileName: "bedroom-1.jpg", label: "Bedroom" },
      { fileName: "building-entrance.jpg", label: "Entrance" },
    ],
  },
};
