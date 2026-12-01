import { describe, expect, it } from "vitest";
import {
  greetingForHour,
  toPublisherSummaryCards,
  toStewardSummaryCards,
} from "@/features/dashboard/lib/view";

describe("toStewardSummaryCards", () => {
  it("maps steward and approval queue counts", () => {
    const cards = toStewardSummaryCards({
      toReview: 7,
      needsCorrection: 2,
      awaitingApproval: 1,
    });
    expect(cards[0]?.source).toBe("toReview");
    expect(cards[0]?.value).toBe("7");
    expect(cards[0]?.href).toBe("/admin/review");
    expect(cards[1]?.source).toBe("needsCorrection");
    expect(cards[1]?.href).toBe("/admin/review?view=needs-correction");
    expect(cards[2]?.source).toBe("awaitingApproval");
    expect(cards[2]?.href).toBe("/admin/properties?tab=awaiting");
  });
});

describe("toPublisherSummaryCards", () => {
  it("maps the publishing desks", () => {
    const cards = toPublisherSummaryCards({
      published: 2,
      ready: 1,
      unpublished: 3,
      archived: 4,
    });
    expect(cards.map((card) => card.href)).toEqual([
      "/admin/properties?desk=published",
      "/admin/properties?desk=ready",
      "/admin/properties?desk=unpublished",
      "/admin/properties?desk=archived",
    ]);
    expect(cards[1]?.value).toBe("1");
    expect(cards[1]?.source).toBe("readyToPublish");
  });
});

describe("greetingForHour", () => {
  it("splits morning, afternoon, and evening", () => {
    expect(greetingForHour(8)).toBe("Good morning");
    expect(greetingForHour(14)).toBe("Good afternoon");
    expect(greetingForHour(20)).toBe("Good evening");
  });
});
