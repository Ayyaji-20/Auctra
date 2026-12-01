import { describe, expect, it } from "vitest";
import { deriveInitials, deriveRoleLabel } from "@/lib/auth/profile";

describe("deriveRoleLabel", () => {
  it("labels approver groups clearly", () => {
    expect(deriveRoleLabel(["BANK"])).toBe("Bank approver");
    expect(deriveRoleLabel(["LEGAL"])).toBe("Legal approver");
    expect(deriveRoleLabel(["FINANCE"])).toBe("Finance approver");
  });

  it("prefers steward roles when present with approver groups", () => {
    expect(deriveRoleLabel(["BANK", "PROPERTY_OPERATIONS"])).toBe(
      "Property operations",
    );
  });

  it("falls back to Operator when no groups are assigned", () => {
    expect(deriveRoleLabel([])).toBe("Operator");
  });
});

describe("deriveInitials", () => {
  it("uses the first and last name letters", () => {
    expect(deriveInitials("Bank admin")).toBe("BA");
  });
});
