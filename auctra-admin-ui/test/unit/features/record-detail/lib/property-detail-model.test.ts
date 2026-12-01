import { describe, expect, it } from "vitest";
import type { CataloguePropertyDetail } from "@/lib/api/types/catalogue";
import {
  auctionFactsFromLinkedAuction,
  ownerFactsFromCatalogue,
  ownerHasData,
  propertyFactsFromCatalogue,
} from "@/features/record-detail/lib/property-detail-model";

function property(
  overrides: Partial<CataloguePropertyDetail> = {},
): CataloguePropertyDetail {
  return {
    propertyId: "p1",
    publicId: "pub-1",
    reference: "PROP-000006",
    title: "House",
    addressLine: "Khasra No. 342",
    city: "Pantnagar",
    state: "Uttarakhand",
    propertyType: "RESIDENTIAL",
    bankName: "Union Bank of India",
    linkedAuctionCount: 0,
    nextAuctionStartsAt: null,
    websiteState: "NOT_PUBLISHED",
    overallApproval: { completed: 3, total: 3 },
    updatedAt: "2026-10-13T00:00:00.000Z",
    version: 1,
    occupancy: "Symbolic",
    ownershipType: null,
    area: { value: "81.31", unit: "SQ_M" },
    coordinates: null,
    source: {
      sourceCode: "banknet",
      sourceId: null,
      sourceUrl: "https://example.test/listing",
      sourcePropertyId: null,
      observedAt: null,
    },
    images: [],
    documents: [],
    publicUrl: null,
    linkedAuctions: [],
    approvalSteps: [],
    ownerName: "Ramesh",
    borrowerName: "Suresh",
    borrowerAddress: "Indore",
    ...overrides,
  };
}

describe("property detail catalogue mapper", () => {
  it("keeps owner fields that the catalogue API already returns", () => {
    const owner = ownerFactsFromCatalogue(property());
    expect(ownerHasData(owner)).toBe(true);
    expect(owner.ownerName).toBe("Ramesh");
    expect(owner.borrowerName).toBe("Suresh");
    expect(owner.borrowerAddress).toBe("Indore");
  });

  it("maps known property fields and leaves missing case-only fields empty", () => {
    const facts = propertyFactsFromCatalogue(property());
    expect(facts.propertyType).toBe("RESIDENTIAL");
    expect(facts.addressLine).toBe("Khasra No. 342");
    expect(facts.cityState).toBe("Pantnagar, Uttarakhand");
    expect(facts.areaLabel).toBe("81.31 SQ_M");
    expect(facts.sourceUrl).toBe("https://example.test/listing");
    expect(facts.subType).toBeNull();
    expect(facts.locality).toBeNull();
    expect(facts.carpetAreaLabel).toBeNull();
  });

  it("reads property and auction details in the review-case shape", () => {
    const facts = propertyFactsFromCatalogue(
      property({
        ownershipType: null,
        details: {
          propertyType: "RESIDENTIAL",
          subType: "Apartment",
          ownershipType: "Freehold",
          titleDeedType: "Sale deed",
          ownerName: "From details",
          address: {
            line1: "12 MG Road",
            locality: "Indiranagar",
            district: "Bengaluru Urban",
            city: "Bengaluru",
            state: "KA",
            postalCode: "560001",
          },
          builtUpArea: { value: "1350", unit: "SQ_FT" },
          amenities: ["Lift", "Power backup"],
          floor: "3",
          rooms: 3,
          symbolicPossessionOn: "2026-05-01",
        },
        linkedAuctions: [
          {
            auctionId: "a1",
            publicId: "auc-pub",
            reference: "AUC-000001",
            startsAt: "2026-09-01T10:00:00.000Z",
            reserveAmount: "1500000",
            emdAmount: "150000",
            currency: "INR",
            platform: "BAANKNET",
            status: "DRAFT",
            overallApproval: { completed: 3, total: 3 },
            details: {
              bankName: "State Bank of India",
              branchIfsc: "SBIN0001234",
              sourceAuctionId: "AUC-f277caa9",
              contactName: "R. Rao",
              reservePrice: { amount: "1500000", currency: "INR" },
              emdAmount: { amount: "150000", currency: "INR" },
              auctionStartsAt: "2026-09-01T10:00:00.000Z",
              status: "DRAFT",
            },
          },
        ],
      }),
    );
    const owner = ownerFactsFromCatalogue(
      property({
        details: { ownershipType: "Freehold", ownerName: "From details" },
      }),
    );
    const auction = auctionFactsFromLinkedAuction(
      property().linkedAuctions[0] ?? {
        auctionId: "a1",
        publicId: "auc-pub",
        reference: "AUC-000001",
        startsAt: "2026-09-01T10:00:00.000Z",
        reserveAmount: "1500000",
        emdAmount: "150000",
        currency: "INR",
        platform: "BAANKNET",
        status: "DRAFT",
        overallApproval: { completed: 3, total: 3 },
        details: {
          bankName: "State Bank of India",
          branchIfsc: "SBIN0001234",
          sourceAuctionId: "AUC-f277caa9",
          contactName: "R. Rao",
        },
      },
      "https://example.test/listing",
    );

    expect(facts.subType).toBe("Apartment");
    expect(facts.locality).toBe("Indiranagar");
    expect(facts.builtUpAreaLabel).toBe("1350 SQ_FT");
    expect(facts.amenities).toBe("Lift, Power backup");
    expect(facts.bankName).toBe("State Bank of India");
    expect(owner.ownershipType).toBe("Freehold");
    expect(owner.ownerName).toBe("From details");
    expect(auction.branchIfsc).toBe("SBIN0001234");
    expect(auction.officerName).toBe("R. Rao");
    expect(auction.sourceAuctionId).toBe("AUC-f277caa9");
  });
});
