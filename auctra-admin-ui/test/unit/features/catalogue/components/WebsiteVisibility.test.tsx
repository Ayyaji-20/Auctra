import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WebsiteVisibilityBadge } from "@/features/catalogue/components/WebsiteVisibilityBadge";
import { PropertiesTable } from "@/features/properties/components/PropertiesTable";
import { AuctionsTable } from "@/features/auctions/components/AuctionsTable";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

describe("website visibility", () => {
  it("renders visible and hidden as text, with a distinct unavailable state", () => {
    expect(
      renderToStaticMarkup(<WebsiteVisibilityBadge visibility="VISIBLE" />),
    ).toContain("Visible");
    expect(
      renderToStaticMarkup(<WebsiteVisibilityBadge visibility="HIDDEN" />),
    ).toContain("Hidden");
    const missing = renderToStaticMarkup(<WebsiteVisibilityBadge />);
    expect(missing).toContain("Unavailable");
    expect(missing).not.toContain("Hidden");
  });

  it("shows backend visibility separately from a property's publication status", () => {
    const html = renderToStaticMarkup(
      <PropertiesTable
        items={[
          {
            key: "property",
            href: "/property",
            title: "Property",
            subtitle: "Reference",
            propertyType: "RESIDENTIAL",
            bankName: null,
            auctionsLabel: "0 auctions",
            auctionsDate: null,
            auctionsRelative: null,
            publishingStatus: "PUBLISHED",
            websiteVisibility: "HIDDEN",
            updatedAt: "2026-10-26T00:00:00Z",
          },
        ]}
      />,
    );
    expect(html).toContain("Website visibility");
    expect(html).toContain("Published");
    expect(html).toContain("Hidden");
  });

  it("uses the same visibility column in the auction table", () => {
    const html = renderToStaticMarkup(
      <AuctionsTable
        items={[
          {
            key: "auction",
            href: "/auction",
            reference: "Auction",
            propertyTitle: "Property",
            propertyHint: "Reference",
            bankName: null,
            startsAt: null,
            reserveAmount: null,
            currency: null,
            websiteVisibility: "VISIBLE",
          },
        ]}
      />,
    );
    expect(html).toContain("Website visibility");
    expect(html).toContain("Visible");
  });
});
