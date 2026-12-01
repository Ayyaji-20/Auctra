import { describe, expect, it } from "vitest";
import type { WorkflowItem } from "@/lib/api/resources/catalogue-workflow";
import {
  workflowPageOffset,
  workflowPropertyRow,
  workflowAuctionRow,
} from "@/features/catalogue/lib/workflow";

const item: WorkflowItem = {
  id: "property",
  kind: "PROPERTY",
  source: "catalogue",
  bucket: "ready",
  publicId: "property-public",
  reviewCaseId: "review",
  propertyId: "property",
  propertyPublicId: "property-public",
  reference: "PROP-000123",
  propertyReference: "PROP-000123",
  title: "Property title",
  city: "Pune",
  state: "Maharashtra",
  propertyType: "RESIDENTIAL",
  bankName: "Source Bank",
  platform: "BAANKNET",
  status: "SCHEDULED",
  startsAt: null,
  reserveAmount: "987654.32",
  currency: "INR",
  updatedAt: "2026-10-26T00:00:00Z",
  approvalCompleted: 4,
  approvalTotal: 5,
  linkedAuctionCount: 0,
  websiteState: "NOT_PUBLISHED",
  websiteVisibility: "HIDDEN",
  updateReady: false,
};

describe("workflow rows", () => {
  it("supports older API page metadata without inventing a record position", () => {
    expect(
      workflowPageOffset(
        { limit: 10 },
        { cursor: "second", cursorTrail: [""] },
      ),
    ).toBe(10);
    expect(
      workflowPageOffset({ limit: 10 }, { cursor: "unknown", cursorTrail: [] }),
    ).toBeUndefined();
    expect(
      workflowPageOffset(
        { offset: 30, limit: 10 },
        { cursor: "opaque", cursorTrail: [] },
      ),
    ).toBe(30);
  });
  it("preserves backend approval progress and bank details without an auction", () => {
    const row = workflowPropertyRow(
      item,
      "/admin/properties?tab=not-published",
    );
    expect(row.approvalCompleted).toBe(4);
    expect(row.approvalTotal).toBe(5);
    expect(row.bankName).toBe("Source Bank");
    expect(row.websiteVisibility).toBe("HIDDEN");
    expect(row.auctionsLabel).toBe("0 auctions");
    expect(row.publishingStatus).toBe("READY");
    expect(row.href).toContain(
      "returnTo=%2Fadmin%2Fproperties%3Ftab%3Dnot-published",
    );
  });

  it("preserves auction amounts and routes pending decisions through the review case", () => {
    const row = workflowAuctionRow(
      { ...item, kind: "AUCTION", source: "review", bucket: "awaiting" },
      "/admin/auctions?tab=awaiting",
    );
    expect(row.href).toContain("/admin/auctions/case/review?");
    expect(row.reserveAmount).toBe(item.reserveAmount);
    expect(row.currency).toBe(item.currency);
    expect(row.websiteVisibility).toBe("HIDDEN");
    expect(row.approvalTotal).toBe(item.approvalTotal);
  });
});
