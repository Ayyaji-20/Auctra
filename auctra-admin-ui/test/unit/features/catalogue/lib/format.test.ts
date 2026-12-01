import { describe, expect, it } from "vitest";
import {
  approvalLabel,
  displayOrDash,
  formatArea,
  formatCatalogueDateTime,
  formatIndianRupees,
  formatRelativeAuction,
  formatReserve,
  websiteStateLabel,
} from "@/features/catalogue/lib/format";

describe("catalogue format", () => {
  it("formats reserve in lakhs", () => {
    expect(formatReserve("8200000")).toBe("₹82.0 L");
    expect(formatReserve(null)).toBe("—");
  });

  it("formats relative auction dates", () => {
    const now = Date.parse("2026-09-21T00:00:00.000Z");
    expect(formatRelativeAuction("2026-09-24T11:00:00.000Z", now)).toBe("in 3 days");
    expect(formatRelativeAuction(null)).toBe("No upcoming");
  });

  it("labels website state and approval progress", () => {
    expect(websiteStateLabel("PUBLISHED")).toBe("Published");
    expect(websiteStateLabel("NOT_PUBLISHED")).toBe("Not published");
    expect(websiteStateLabel("REMOVED")).toBe("Unpublished");
    expect(approvalLabel({ completed: 2, total: 3 })).toBe("2 of 3");
    expect(displayOrDash("")).toBe("—");
  });

  it("formats area units", () => {
    expect(formatArea({ value: "1180", unit: "SQ_FT" })).toBe("1,180 sq ft");
  });

  it("formats Indian rupees and date-time for auction metrics", () => {
    expect(formatIndianRupees("8200000")).toBe("₹82,00,000");
    expect(formatCatalogueDateTime(null)).toBe("—");
  });
});
