import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import * as workflowApi from "@/lib/api/resources/catalogue-workflow";
import * as reviewCasesApi from "@/lib/api/resources/review-cases";
import * as sourceListingsApi from "@/lib/api/resources/source-listings";
import { loadQueueBadges } from "@/app/admin/_lib/queue-badges.server";

function summary(all: number) {
  return {
    counts: {
      all,
      awaiting: 0,
      ready: 0,
      published: all,
      unpublished: 0,
      archived: 0,
      rejected: 0,
    },
    facets: {
      cities: [],
      banks: [],
      propertyTypes: [],
      platforms: [],
      statuses: [],
    },
  } as Awaited<ReturnType<typeof workflowApi.getWorkflowSummary>>;
}

describe("loadQueueBadges", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("uses independent backend workflow summaries for properties and auctions", async () => {
    const getSummary = vi
      .spyOn(workflowApi, "getWorkflowSummary")
      .mockImplementation(async (section) =>
        summary(section === "properties" ? 17 : 19),
      );
    vi.spyOn(reviewCasesApi, "listReviewCases").mockResolvedValue({
      items: [],
      total: 0,
      nextCursor: null,
    });
    vi.spyOn(sourceListingsApi, "listSourceListings").mockResolvedValue({
      items: [],
      total: 0,
      nextCursor: null,
    });

    const result = await loadQueueBadges(
      ["candidate:review", "catalogue:read"],
      ["stewards"],
    );

    expect(getSummary).toHaveBeenCalledWith("properties");
    expect(getSummary).toHaveBeenCalledWith("auctions");
    expect(result.badges.properties).toBe(17);
    expect(result.badges.auctions).toBe(19);
    expect(result.badges.review).toBe(0);
    expect(result.badges.intervention).toBe(0);
    expect(result.unavailable).toEqual([]);
  });

  it("preserves zero and marks a failed summary unavailable", async () => {
    vi.spyOn(workflowApi, "getWorkflowSummary").mockImplementation(
      async (section) => {
        if (section === "properties") throw new Error("summary failed");
        return summary(0);
      },
    );

    const result = await loadQueueBadges(
      ["property:publish", "catalogue:read"],
      [],
    );

    expect(result.badges.properties).toBeUndefined();
    expect(result.badges.auctions).toBe(0);
    expect(result.unavailable).toContain("properties");
    expect(result.unavailable).not.toContain("auctions");
  });

  it("uses the same property summary for a publisher badge", async () => {
    const getSummary = vi
      .spyOn(workflowApi, "getWorkflowSummary")
      .mockResolvedValue(summary(15));

    const result = await loadQueueBadges(["property:publish"], []);

    expect(getSummary).toHaveBeenCalledExactlyOnceWith("properties");
    expect(result.badges.properties).toBe(15);
    expect(result.badges.auctions).toBeUndefined();
    expect(result.unavailable).toEqual([]);
  });
});
