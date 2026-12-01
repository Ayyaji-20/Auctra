import { describe, expect, it } from "vitest";
import { isReviewFieldVisible } from "@/features/review/lib/form-config";
import type { ReviewDraftValues } from "@/features/review/lib/draft";

const alwaysVisible: (keyof ReviewDraftValues)[] = [
  "line1",
  "areaValue",
  "builtUpValue",
  "carpetValue",
];

describe("isReviewFieldVisible", () => {
  it("shows rooms and parking for RESIDENTIAL Flat", () => {
    expect(isReviewFieldVisible("RESIDENTIAL", "Flat", "rooms")).toBe(true);
    expect(isReviewFieldVisible("RESIDENTIAL", "Flat", "carParking")).toBe(true);
    expect(isReviewFieldVisible("RESIDENTIAL", "Flat", "builtUpValue")).toBe(
      true,
    );
  });

  it.each(["COMMERCIAL", "OTHER"] as const)(
    "shows all dwelling fields for %s without a land subtype",
    (type) => {
      expect(isReviewFieldVisible(type, "", "rooms")).toBe(true);
      expect(isReviewFieldVisible(type, "Office", "rooms")).toBe(true);
      expect(isReviewFieldVisible(type, "Other", "carParking")).toBe(true);
      expect(isReviewFieldVisible(type, "", "furnishing")).toBe(true);
    },
  );

  it("hides agricultural dwelling fields but keeps parking and area", () => {
    expect(isReviewFieldVisible("AGRICULTURAL", "Farm Land", "rooms")).toBe(
      false,
    );
    expect(isReviewFieldVisible("AGRICULTURAL", "", "furnishing")).toBe(false);
    expect(isReviewFieldVisible("AGRICULTURAL", "", "carParking")).toBe(true);
    for (const name of alwaysVisible) {
      expect(isReviewFieldVisible("AGRICULTURAL", "", name)).toBe(true);
    }
  });

  it("hides industrial rooms, bathrooms, and furnishing", () => {
    expect(isReviewFieldVisible("INDUSTRIAL", "Factory", "rooms")).toBe(false);
    expect(isReviewFieldVisible("INDUSTRIAL", "Factory", "bathrooms")).toBe(
      false,
    );
    expect(isReviewFieldVisible("INDUSTRIAL", "Factory", "furnishing")).toBe(
      false,
    );
    expect(isReviewFieldVisible("INDUSTRIAL", "Factory", "floor")).toBe(true);
    expect(isReviewFieldVisible("INDUSTRIAL", "Factory", "carParking")).toBe(
      true,
    );
  });

  it("hides dwelling + parking for RESIDENTIAL Plot", () => {
    expect(isReviewFieldVisible("RESIDENTIAL", "Plot", "rooms")).toBe(false);
    expect(isReviewFieldVisible("RESIDENTIAL", "Plot", "carParking")).toBe(
      false,
    );
    expect(isReviewFieldVisible("RESIDENTIAL", "Plot", "ageOfConstruction")).toBe(
      false,
    );
    expect(isReviewFieldVisible("RESIDENTIAL", "Plot", "builtUpValue")).toBe(
      true,
    );
  });

  it("hides dwelling + parking for OTHER + Plot (scraped mismatch)", () => {
    expect(isReviewFieldVisible("OTHER", "Plot", "rooms")).toBe(false);
    expect(isReviewFieldVisible("OTHER", "Plot", "bathrooms")).toBe(false);
    expect(isReviewFieldVisible("OTHER", "Plot", "carParking")).toBe(false);
    expect(isReviewFieldVisible("OTHER", "Plot", "ageOfConstruction")).toBe(
      false,
    );
    expect(isReviewFieldVisible("OTHER", "Plot", "projectName")).toBe(false);
    expect(isReviewFieldVisible("OTHER", "Plot", "areaValue")).toBe(true);
    expect(isReviewFieldVisible("OTHER", "Plot", "line1")).toBe(true);
  });

  it("hides dwelling fields for COMMERCIAL Commercial Plot", () => {
    expect(
      isReviewFieldVisible("COMMERCIAL", "Commercial Plot", "rooms"),
    ).toBe(false);
    expect(
      isReviewFieldVisible("COMMERCIAL", "Commercial Plot", "carParking"),
    ).toBe(false);
    expect(
      isReviewFieldVisible("COMMERCIAL", "Commercial Plot", "builtUpValue"),
    ).toBe(true);
  });

  it("matches land subtypes case-insensitively", () => {
    expect(isReviewFieldVisible("OTHER", "plot", "rooms")).toBe(false);
    expect(isReviewFieldVisible("OTHER", "PLOT", "carParking")).toBe(false);
  });

  it.each(["", "UNKNOWN"] as const)(
    "shows all tested fields when property type is %s",
    (type) => {
      expect(isReviewFieldVisible(type, "", "rooms")).toBe(true);
      expect(isReviewFieldVisible(type, "", "carParking")).toBe(true);
      for (const name of alwaysVisible) {
        expect(isReviewFieldVisible(type, "", name)).toBe(true);
      }
    },
  );
});
