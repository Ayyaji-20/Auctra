import { describe, expect, it } from "vitest";
import {
  normalizePropertyFacing,
  PROPERTY_FACING_OPTIONS,
  propertyFacingLabel,
} from "@/features/review/lib/property-facing";

describe("property facing options", () => {
  it("pairs the eight enum values with complete direction names", () => {
    expect(PROPERTY_FACING_OPTIONS).toEqual([
      { code: "N", label: "North" },
      { code: "NE", label: "North-East" },
      { code: "E", label: "East" },
      { code: "SE", label: "South-East" },
      { code: "S", label: "South" },
      { code: "SW", label: "South-West" },
      { code: "W", label: "West" },
      { code: "NW", label: "North-West" },
    ]);
  });

  it("normalizes stored labels to API codes", () => {
    expect(normalizePropertyFacing("North-East")).toBe("NE");
    expect(normalizePropertyFacing(" e ")).toBe("E");
    expect(normalizePropertyFacing("unknown direction")).toBe("");
  });

  it("shows the dropdown label for a stored facing code", () => {
    expect(propertyFacingLabel("E")).toBe("East");
    expect(propertyFacingLabel("NE")).toBe("North-East");
    expect(propertyFacingLabel("North-West")).toBe("North-West");
    expect(propertyFacingLabel(null)).toBeNull();
  });
});
