import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AuctionDetailsCard } from "@/features/record-detail/components/AuctionDetailPanels";
import { CatalogueDocumentCards } from "@/features/catalogue/components/CatalogueDocumentCards";
import { PropertyFactsCard } from "@/features/record-detail/components/property-detail-panels";
import { auctionDetailFromCase } from "@/features/record-detail/lib/auction-detail-model";
import { propertyFactsFromReviewCase } from "@/features/record-detail/lib/property-detail-model";
import type { ReviewCaseDetail } from "@/lib/api/types/review";

const detail: ReviewCaseDetail = {
  reviewCase: {
    id: "case-1",
    reviewSubjectKey: "property-1",
    caseType: "CREATE",
    status: "OPEN",
    catalogueActionIntent: "CREATE",
    canonicalPropertyId: null,
    version: 1,
    openedAt: "2026-10-22T10:00:00Z",
    closedAt: null,
  },
  mergedDraft: {
    property: { isLoanAvailable: false },
    auction: {
      generalOfficerName: "Bank Officer",
      generalOfficerDesignation: "Manager",
      contactName: "Inspection Officer",
      incrementPrice: { amount: "10000.00", currency: "INR" },
      incrementPriceDuringExtension: { amount: "5000.00", currency: "INR" },
      extensionTriggerWindowMinutes: 0,
      extensionDurationMinutes: 10,
    },
  },
  validationErrors: [],
  possibleMatches: [],
};

describe("enrichment detail panels", () => {
  it("combines the officer and designation without replacing inspection contact", () => {
    const html = renderToStaticMarkup(
      <AuctionDetailsCard
        model={auctionDetailFromCase(detail, "Awaiting approval")}
      />,
    );
    expect(html).toContain("Auction officer &amp; designation");
    expect(html).toContain("Inspection contact name");
    expect(html).toContain("Bank Officer — Manager");
    expect(html).toContain("Inspection Officer");
    expect(html).toContain("Increment price during extension");
    expect(html).toContain("0 minutes");
    expect(html).toContain("10 minutes");
  });

  it("shows No for a known false loan flag and Not provided for unknown", () => {
    const known = renderToStaticMarkup(
      <PropertyFactsCard facts={propertyFactsFromReviewCase(detail)} />,
    );
    expect(known).toContain("Available for loan offer");
    expect(known).toContain(">No<");
    const unknown = renderToStaticMarkup(
      <PropertyFactsCard
        facts={propertyFactsFromReviewCase({ ...detail, mergedDraft: {} })}
      />,
    );
    expect(unknown).toContain("Not provided");
  });

  it("renders the auction document card below the property card with download actions", () => {
    const html = renderToStaticMarkup(
      <CatalogueDocumentCards
        documents={[
          {
            fileName: "property.pdf",
            label: "DOCUMENT",
            url: "https://example.invalid/property.pdf",
          },
          {
            fileName: "auction.pdf",
            label: "NOTICE",
            url: "https://example.invalid/auction.pdf",
            sourceReferences: [
              {
                subjectScope: "AUCTION",
                sourceDocumentId: "auction-doc",
                sourceAuctionId: "368955",
                sourceUrl: "https://example.invalid/auction.pdf",
              },
            ],
          },
        ]}
      />,
    );
    expect(html.indexOf("Property documents")).toBeLessThan(
      html.indexOf("Auction documents"),
    );
    expect(html).toContain('aria-label="Download auction.pdf"');
  });

  it("omits the auction document card when there are no auction documents", () => {
    const html = renderToStaticMarkup(
      <CatalogueDocumentCards documents={[]} />,
    );
    expect(html).not.toContain("Auction documents");
  });
});
