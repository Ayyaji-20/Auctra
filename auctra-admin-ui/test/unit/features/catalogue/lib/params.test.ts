import { describe, expect, it } from "vitest";
import {
  nextAuctionPageHref,
  previousAuctionPageHref,
  nextPropertyPageHref,
  previousPropertyPageHref,
  parseAuctionCatalogueParams,
  parsePropertyCatalogueParams,
  toAuctionSearch,
  toPropertySearch,
} from "@/features/catalogue/lib/params";

import { workflowQuery } from "@/features/catalogue/lib/workflow";

describe("catalogue params", () => {
  it("parses property filters from the URL", () => {
    const params = parsePropertyCatalogueParams({
      q: "Kothrud",
      city: "Pune",
      websiteState: "PUBLISHED",
      sort: "nextAuctionAt",
    });
    expect(params.q).toBe("Kothrud");
    expect(params.tab).toBe("all");
    expect(params.websiteState).toBe("PUBLISHED");
    expect(workflowQuery(params).sort).toBe("nextAuctionAt");
    expect(toPropertySearch(params)).toContain("websiteState=PUBLISHED");
  });

  it("ignores unknown website state and auction status", () => {
    expect(
      parsePropertyCatalogueParams({ websiteState: "LIVE" }).websiteState,
    ).toBe("");
    expect(parseAuctionCatalogueParams({ status: "SOLD" }).status).toBe("");
  });

  it("maps property and auction tabs onto list filters", () => {
    expect(
      workflowQuery(parsePropertyCatalogueParams({ tab: "published" })).desk,
    ).toBe("published");
    expect(
      workflowQuery(parsePropertyCatalogueParams({ tab: "archived" })).desk,
    ).toBe("archived");
    expect(
      workflowQuery(parseAuctionCatalogueParams({ tab: "withdrawn" })).status,
    ).toBe("CANCELLED");
    expect(
      workflowQuery(parseAuctionCatalogueParams({ tab: "scheduled" })).status,
    ).toBe("SCHEDULED");
  });

  it("parses auction filters and serializes them back", () => {
    const params = parseAuctionCatalogueParams({
      q: "AUC-2026",
      bankName: "SBI",
      status: "SCHEDULED",
    });
    expect(params.tab).toBe("all");
    expect(workflowQuery(params).status).toBe("SCHEDULED");
    expect(toAuctionSearch(params)).toBe(
      "/admin/auctions?q=AUC-2026&bankName=SBI&status=SCHEDULED",
    );
  });
  it("preserves the first page in the cursor trail for both sections", () => {
    for (const [parse, next, previous, path] of [
      [
        parsePropertyCatalogueParams,
        nextPropertyPageHref,
        previousPropertyPageHref,
        "/admin/properties",
      ],
      [
        parseAuctionCatalogueParams,
        nextAuctionPageHref,
        previousAuctionPageHref,
        "/admin/auctions",
      ],
    ] as const) {
      const first = parse({ tab: "published", city: "Pune" });
      const secondUrl = new URL(
        next(first as never, "second"),
        "https://internal.invalid",
      );
      const second = parse(Object.fromEntries(secondUrl.searchParams));
      expect(second.cursorTrail).toEqual([""]);
      const thirdUrl = new URL(
        next(second as never, "third"),
        "https://internal.invalid",
      );
      const third = parse(Object.fromEntries(thirdUrl.searchParams));
      expect(third.cursorTrail).toEqual(["", "second"]);
      expect(previous(third as never)).toBe(
        secondUrl.pathname + secondUrl.search,
      );
      expect(previous(second as never)).toBe(path + "?tab=published&city=Pune");
    }
  });

  it("resolves legacy publisher bookmarks consistently before listing or navigation", () => {
    expect(
      workflowQuery(parsePropertyCatalogueParams({ desk: "ready" })).desk,
    ).toBe("ready");
  });
});
