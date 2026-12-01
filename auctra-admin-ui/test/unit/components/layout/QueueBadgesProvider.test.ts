import { describe, expect, it } from "vitest";
import { mergeBadges } from "@/components/layout/QueueBadgesProvider";

describe("mergeBadges", () => {
  it("replaces previous values with successful counts, including zero", () => {
    const previous = {
      review: 15,
      properties: 3,
      intervention: 2,
    };

    const result = {
      badges: {
        review: 0, // Should replace 15 with 0
        properties: 5,
        intervention: 0,
      },
      unavailable: [],
    };

    const merged = mergeBadges(previous, result);

    expect(merged.review).toBe(0);
    expect(merged.properties).toBe(5);
    expect(merged.intervention).toBe(0);
  });

  it("keeps previous valid values when a count is temporarily unavailable", () => {
    const previous = {
      review: 10,
      properties: 4,
    };

    const result = {
      badges: {
        review: 8,
      },
      unavailable: ["properties" as const],
    };

    const merged = mergeBadges(previous, result);

    expect(merged.review).toBe(8);
    expect(merged.properties).toBe(4); // Preserved from previous
  });

  it("removes counts that are no longer applicable to the user's permissions", () => {
    const previous = {
      review: 12,
      properties: 4,
      unassignedLeads: 8,
    };

    // User permissions changed: unassignedLeads is neither in badges nor in unavailable
    const result = {
      badges: {
        review: 11,
      },
      unavailable: [],
    };

    const merged = mergeBadges(previous, result);

    expect(merged.review).toBe(11);
    expect(merged.properties).toBeUndefined();
    expect(merged.unassignedLeads).toBeUndefined();
  });

  it("ignores negative or non-integer values", () => {
    const previous = {
      review: 10,
    };

    const result = {
      badges: {
        review: -1,
        properties: 3.5 as unknown as number,
      },
      unavailable: [],
    };

    const merged = mergeBadges(previous, result as any);

    expect(merged.review).toBeUndefined();
    expect(merged.properties).toBeUndefined();
  });
});
