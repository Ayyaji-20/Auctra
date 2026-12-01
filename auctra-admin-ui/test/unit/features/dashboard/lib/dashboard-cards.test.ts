import { describe, expect, it } from "vitest";
import { dashboardAccess } from "@/features/dashboard/lib/access";
import { dashboardCards, type DashboardCounts } from "@/features/dashboard/lib/view";

const counts: DashboardCounts = {
  toReview: 7,
  needsCorrection: 2,
  awaitingApproval: 3,
  intervention: 1,
  leads: 4,
  properties: 12,
  auctions: 9,
  published: 5,
  ready: 1,
  unpublished: 0,
  archived: 2,
};

const sources = (cards: Array<{ source: string }>) => cards.map((card) => card.source);
const labels = (cards: Array<{ label: string }>) => cards.map((card) => card.label);

describe("dashboard cards", () => {
  it("steward with catalogue: review desks up top, catalogue in its own section", () => {
    const access = dashboardAccess(["candidate:review", "catalogue:read"], []);
    const cards = dashboardCards(access, counts);
    expect(sources(cards.summaryCards)).toEqual([
      "toReview",
      "needsCorrection",
      "awaitingApproval",
    ]);
    expect(sources(cards.catalogueCards)).toEqual([
      "catalogueProperties",
      "catalogueAuctions",
    ]);
    expect(labels(cards.queueCards)).toEqual(["awaiting review", "missing from source"]);
  });

  it("steward without catalogue or approval hides the awaiting-approval card", () => {
    const access = dashboardAccess(["candidate:review"], []);
    expect(sources(dashboardCards(access, counts).summaryCards)).toEqual([
      "toReview",
      "needsCorrection",
    ]);
  });

  it("approver only: one approval card that opens the approval inbox", () => {
    const access = dashboardAccess(["candidate:approve"], []);
    const cards = dashboardCards(access, counts);
    expect(cards.summaryCards).toEqual([
      expect.objectContaining({
        source: "awaitingApproval",
        value: "3",
        href: "/admin/review?inbox=approval",
      }),
    ]);
    expect(cards.queueCards).toEqual([
      expect.objectContaining({ label: "awaiting approval", value: "3" }),
    ]);
  });

  it("publisher only: publishing desks, no catalogue totals", () => {
    const access = dashboardAccess(["property:publish"], []);
    const cards = dashboardCards(access, counts);
    expect(access.showCatalogue).toBe(false);
    expect(sources(cards.summaryCards)).toEqual([
      "published",
      "readyToPublish",
      "unpublished",
      "archived",
    ]);
    expect(cards.queueCards).toEqual([]);
  });

  it("no permissions shows no widgets", () => {
    expect(dashboardAccess([], []).hasAnyWidget).toBe(false);
  });
});
