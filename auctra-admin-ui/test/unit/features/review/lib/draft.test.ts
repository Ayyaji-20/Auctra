import { describe, expect, it } from "vitest";
import {
  correctionsFromDraft,
  EMPTY_DRAFT,
  type ReviewDraftValues,
} from "@/features/review/lib/draft";

function values(overrides: Partial<ReviewDraftValues> = {}): ReviewDraftValues {
  return {
    ...EMPTY_DRAFT,
    assetClass: "",
    propertyType: "",
    subType: "",
    title: "",
    description: "Full description text",
    possessionStatus: "",
    ownershipType: "",
    ownershipOfProperty: "",
    titleDeedType: "",
    line1: "Flat 402",
    locality: "",
    district: "",
    city: "Pune",
    state: "Maharashtra",
    postalCode: "",
    country: "",
    areaValue: "",
    areaUnit: "",
    builtUpValue: "",
    builtUpUnit: "",
    carpetValue: "",
    carpetUnit: "",
    pricePerSqFeet: "",
    latitude: "",
    longitude: "",
    nearestLandmark: "",
    isCorner: "",
    facing: "",
    rawFacing: "",
    furnishing: "",
    floor: "",
    totalFloors: "",
    unitsOnFloor: "",
    rooms: "",
    bathrooms: "",
    carParking: "",
    amenities: "",
    projectName: "",
    developerName: "",
    ageOfConstruction: "",
    waterAvailability: "",
    electricityStatus: "",
    highlights: "",
    symbolicPossessionOn: "",
    physicalPossessionOn: "",
    bankName: "",
    bankBranch: "",
    bankAddress: "",
    branchIfsc: "",
    reserveAmount: "8200000",
    reserveCurrency: "INR",
    emdAmount: "",
    emdCurrency: "",
    indicativeAmount: "",
    indicativeCurrency: "",
    emdStartsAt: "",
    emdDeadlineAt: "",
    auctionStartsAt: "",
    auctionEndsAt: "",
    inspectionAt: "",
    inspectionEndsAt: "",
    auctionStatus: "SCHEDULED",
    legalAction: "",
    sourceAuctionId: "",
    contactName: "",
    contactPhone: "",
    ownerName: "",
    borrowerName: "",
    borrowerAddress: "",
    guarantorName: "",
    guarantorAddress: "",
    ...overrides,
  };
}

describe("correctionsFromDraft", () => {
  it("keeps the full description and omits blank required enums", () => {
    const corrections = correctionsFromDraft(values(), EMPTY_DRAFT);
    expect(corrections.property.description).toBe("Full description text");
    expect(corrections.property).not.toHaveProperty("propertyType");
    expect(corrections.auction.reservePrice).toEqual({
      amount: "8200000",
      currency: "INR",
    });
    expect(corrections.auction.status).toBe("SCHEDULED");
    expect(corrections.auction).not.toHaveProperty("auctionStartsAt");
  });

  it("sends the property-facing enum code", () => {
    const corrections = correctionsFromDraft(values({ facing: "NE" }), values());
    expect(corrections.property.facing).toBe("NE");
  });

  it("patches facing when stored rawFacing is an unnormalized label like North", () => {
    // raw data in DB was "North", normalized in form to "N"
    const original = values({ facing: "N", rawFacing: "North" });
    const current = values({ facing: "N", rawFacing: "North" });
    const corrections = correctionsFromDraft(current, original);
    expect(corrections.property.facing).toBe("N");
  });

  it("patches contactName and contactPhone when changed", () => {
    const original = values({ contactName: "", contactPhone: "" });
    const current = values({
      contactName: "MOUSAM MUSKAB",
      contactPhone: "7903428737",
    });
    const corrections = correctionsFromDraft(current, original);
    expect(corrections.auction.contactName).toBe("MOUSAM MUSKAB");
    expect(corrections.auction.contactPhone).toBe("7903428737");
  });
});
