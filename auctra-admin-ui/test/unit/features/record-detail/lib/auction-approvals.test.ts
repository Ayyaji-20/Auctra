import { describe, expect, it } from "vitest";
import {
  approvalHint,
  approvalStatusLabel,
  approvalTone,
} from "@/features/record-detail/lib/auction-approvals";
import { auctionHeaderSubline } from "@/features/record-detail/lib/auction-detail-model";
import type { AuctionDetailModel } from "@/features/record-detail/lib/auction-detail-model";

describe("auction approval steps", () => {
  it("maps step status to a tone", () => {
    expect(approvalTone("approved")).toBe("approved");
    expect(approvalTone("INHERITED")).toBe("approved");
    expect(approvalTone("REJECTED")).toBe("rejected");
    expect(approvalTone("CANCELLED")).toBe("changes_requested");
    expect(approvalTone("PENDING")).toBe("pending");
  });

  it("shows the property's approval as inherited on the auction", () => {
    expect(approvalStatusLabel("Property approval", "APPROVED")).toBe("Inherited");
    expect(approvalStatusLabel("Finance", "APPROVED")).toBe("Approved");
    expect(approvalStatusLabel("Legal", "CANCELLED")).toBe("Changes requested");
  });

  it("explains inherited and auction steps", () => {
    expect(approvalHint("Property approval", "APPROVED", null, "PROP-000028")).toBe(
      "From PROP-000028",
    );
    expect(approvalHint("Auction review", "PENDING", null, null)).toBe(
      "Reserve, EMD and dates",
    );
    expect(approvalHint("Finance", "PENDING", null, null)).toBeUndefined();
  });
});

describe("auction header subline", () => {
  const model = (parts: Partial<AuctionDetailModel>) =>
    parts as AuctionDetailModel;

  it("names the property and bank", () => {
    expect(
      auctionHeaderSubline(
        model({
          propertyReference: "PROP-000028",
          propertyTitle: "Flat",
          propertyCity: "Pune",
          bankName: "Bank of India",
        }),
      ),
    ).toBe("For PROP-000028 · Flat, Pune — Bank of India");
  });

  it("falls back to the bank, or nothing", () => {
    expect(auctionHeaderSubline(model({ bankName: "Bank of India" }))).toBe(
      "Bank of India",
    );
    expect(auctionHeaderSubline(model({}))).toBeNull();
  });
});
