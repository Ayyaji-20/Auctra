import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { reviewCaseSourceMetadata } from "@/features/review/lib/source-metadata";
import { propertyFactsFromReviewCase } from "@/features/record-detail/lib/property-detail-model";
import { auctionDetailFromCase } from "@/features/record-detail/lib/auction-detail-model";
import { AuctionDetailsCard } from "@/features/record-detail/components/AuctionDetailPanels";
import { PropertyFactsCard } from "@/features/record-detail/components/property-detail-panels";
import { approvalWorkspace } from "../../../../helpers/approval-workspace";

function rawWorkspace() {
  const workspace = approvalWorkspace();
  delete workspace.source;
  workspace.contributions![0].sourceCode = "OLD_SOURCE";
  workspace.contributions![1].sourceCode = "BAANKNET";
  workspace.contributions![1].sourceUrl =
    "https://baanknet.com/property-detail/123/example";
  return workspace;
}

describe("review source metadata", () => {
  it("shows primary contribution source in both approval detail cards without legacy normalization", () => {
    const workspace = rawWorkspace();
    const property = propertyFactsFromReviewCase(workspace);
    const auction = auctionDetailFromCase(workspace, "Awaiting approval");
    expect(property.sourceCode).toBe("BAANKNET");
    expect(auction.sourceCode).toBe("BAANKNET");
    expect(property.sourceUrl).toBe(workspace.contributions![1].sourceUrl);
    expect(auction.platformUrl).toBe(workspace.contributions![1].sourceUrl);
    expect(
      renderToStaticMarkup(<PropertyFactsCard facts={property} />),
    ).toContain("BAANKNET");
    expect(
      renderToStaticMarkup(<AuctionDetailsCard model={auction} />),
    ).toContain("BAANKNET");
  });
  it("preserves explicit source metadata", () => {
    const workspace = rawWorkspace();
    workspace.source = {
      sourceCode: "REVIEWED_SOURCE",
      sourceUrl: "https://example.com/reviewed",
    };
    expect(reviewCaseSourceMetadata(workspace)).toEqual(workspace.source);
  });
  it("leaves missing source evidence empty instead of deriving it from the case identifier", () => {
    const workspace = rawWorkspace();
    workspace.contributions = [];
    expect(propertyFactsFromReviewCase(workspace).sourceCode).toBeNull();
    expect(
      auctionDetailFromCase(workspace, "Awaiting approval").sourceCode,
    ).toBeNull();
  });
  it("shows auction status independently from approval status", () => {
    const workspace = rawWorkspace();
    workspace.mergedDraft.auction!.status = "CLOSED";
    const model = auctionDetailFromCase(workspace, "Awaiting approval");
    expect(model.statusLabel).toBe("Awaiting approval");
    expect(model.auctionStatus).toBe("CLOSED");
    const html = renderToStaticMarkup(<AuctionDetailsCard model={model} />);
    expect(html).toContain("Auction status");
    expect(html).toContain("Closed");
  });
});
