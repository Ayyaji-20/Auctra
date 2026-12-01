import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DraftContext } from "@/features/review/components/ReviewDraftProvider";
import type { ReviewDraftContextValue } from "@/features/review/components/ReviewDraftProvider";
import { ReviewRecordFields } from "@/features/review/components/ReviewRecordFields";

vi.mock("@/features/review/components/ReviewPropertyFields", () => ({
  ReviewPropertyFields: () => <section>Property details</section>,
}));
vi.mock("@/features/review/components/ReviewOwnerFields", () => ({
  ReviewOwnerFields: () => <section>Owner details</section>,
}));
vi.mock("@/features/review/components/ReviewAuctionFields", () => ({
  ReviewAuctionFields: () => <section>Auction details</section>,
}));

function renderFields(returnedSubjects: Array<"PROPERTY" | "AUCTION">) {
  return renderToStaticMarkup(
    <DraftContext.Provider
      value={{ returnedSubjects } as ReviewDraftContextValue}
    >
      <ReviewRecordFields />
    </DraftContext.Provider>,
  );
}

describe("review record section order", () => {
  it("leads with auction when only the auction was sent back", () => {
    const html = renderFields(["AUCTION"]);
    expect(html.indexOf("Auction details")).toBeLessThan(
      html.indexOf("Property details"),
    );
    expect(html).toContain("The property was not sent back");
  });

  it("leads with property when only the property was sent back", () => {
    const html = renderFields(["PROPERTY"]);
    expect(html.indexOf("Property details")).toBeLessThan(
      html.indexOf("Auction details"),
    );
    expect(html).toContain("The auction was not sent back");
  });

  it("keeps property then auction when both were sent back", () => {
    const html = renderFields(["PROPERTY", "AUCTION"]);
    expect(html.indexOf("Property details")).toBeLessThan(
      html.indexOf("Auction details"),
    );
    expect(html).not.toContain("was not sent back");
  });

  it("keeps property then auction when neither was sent back", () => {
    const html = renderFields([]);
    expect(html.indexOf("Property details")).toBeLessThan(
      html.indexOf("Auction details"),
    );
  });
});
