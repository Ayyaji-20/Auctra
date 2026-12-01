import { describe, expect, it } from "vitest";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import {
  changesBetween,
  changesFromPreviousRun,
  changesFromRecrawl,
} from "@/features/review/lib/changes";

function detail(caseType: string, fields: unknown[]) {
  return {
    reviewCase: { caseType },
    existingCatalogue: { property: { publicId: "p1" } },
    union: { fields, conflicts: [] },
  } as unknown as ReviewCaseDetail;
}

describe("changesFromPreviousRun", () => {
  it("lists fields the portal changed since the approved run", () => {
    const changes = changesFromPreviousRun(
      detail("UPDATE", [
        {
          path: "auction.reservePrice.amount",
          catalogueValue: "5800000",
          value: "5400000.00",
        },
        { path: "property.title", catalogueValue: "Same", value: "Same" },
        {
          path: "property.address.locality",
          catalogueValue: null,
          value: "Wagholi",
        },
        { path: "auction.status", catalogueValue: "DRAFT", value: "SCHEDULED" },
        {
          path: "auction.emdAmount.amount",
          catalogueValue: "580000",
          value: "580000.00",
        },
      ]),
    );
    expect(changes).toEqual([
      {
        field: "locality",
        label: "Locality",
        previous: "",
        current: "Wagholi",
      },
      {
        field: "reserveAmount",
        label: "Reserve price",
        previous: "₹58,00,000",
        current: "₹54,00,000",
      },
      {
        field: "auctionStatus",
        label: "Auction status",
        previous: "Draft",
        current: "Scheduled",
      },
    ]);
  });

  it("shows nothing for new properties", () => {
    expect(
      changesFromPreviousRun(
        detail("CREATE", [
          { path: "property.title", catalogueValue: "A", value: "B" },
        ]),
      ),
    ).toEqual([]);
  });
});

describe("changesBetween", () => {
  it("compares catalogue and approved values for a waiting update", () => {
    expect(
      changesBetween([
        { path: "property.title", catalogueValue: "Old", value: "New" },
        {
          path: "property.address.city",
          catalogueValue: "Pune",
          value: "Pune",
        },
      ]),
    ).toEqual([
      { field: "title", label: "Title", previous: "Old", current: "New" },
    ]);
  });
});

describe("changesFromRecrawl", () => {
  function recrawlDetail(recrawlReset: boolean, contributions: unknown[]) {
    return {
      reviewCase: { caseType: "CREATE", recrawlReset },
      contributions,
    } as unknown as ReviewCaseDetail;
  }

  const submitted = {
    candidateId: "c1",
    sourceId: "s1",
    queueDisposition: "QUEUE",
    observedAt: "2026-10-12T10:00:00.000Z",
    effective: { property: { title: "Flat", city: "Indore" } },
  };
  const recrawled = {
    candidateId: "c2",
    sourceId: "s1",
    queueDisposition: "QUEUE",
    observedAt: "2026-10-13T10:00:00.000Z",
    effective: { property: { title: "Flat in Jakhya", city: "Indore" } },
  };

  it("compares the submitted record with the newest crawl from the same portal", () => {
    expect(
      changesFromRecrawl(recrawlDetail(true, [recrawled, submitted])),
    ).toEqual([
      {
        field: "title",
        label: "Title",
        previous: "Flat",
        current: "Flat in Jakhya",
      },
    ]);
  });

  it("shows nothing unless approval was auto-reverted", () => {
    expect(
      changesFromRecrawl(recrawlDetail(false, [submitted, recrawled])),
    ).toEqual([]);
  });

  it("shows nothing when the new record came from another portal", () => {
    expect(
      changesFromRecrawl(
        recrawlDetail(true, [submitted, { ...recrawled, sourceId: "s2" }]),
      ),
    ).toEqual([]);
  });
});
