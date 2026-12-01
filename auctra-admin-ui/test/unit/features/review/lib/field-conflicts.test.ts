import { describe, expect, it } from "vitest";
import { extractFieldConflicts } from "@/features/review/lib/field-conflicts";

const source = (sourceCode: string) => ({
  candidateId: "c",
  sourceId: "s",
  sourceCode,
  observedAt: "2026-10-01T00:00:00Z",
});

describe("field conflicts", () => {
  it("maps conflicting source values to draft fields", () => {
    expect(
      extractFieldConflicts([
        {
          path: "auction.reservePrice.amount",
          options: [
            { value: { amount: "100000" }, sources: [source("banknet")] },
            { value: "120000", sources: [source("__catalogue__")] },
          ],
        },
      ]),
    ).toEqual({
      reserveAmount: {
        path: "auction.reservePrice.amount",
        options: [
          { valueText: "100000", sourceLabel: "BANKNET" },
          { valueText: "120000", sourceLabel: "Catalogue" },
        ],
      },
    });
  });

  it("ignores unknown paths and single-value conflicts", () => {
    expect(
      extractFieldConflicts([
        { path: "property.unknown", options: [{ value: "a", sources: [] }, { value: "b", sources: [] }] },
        { path: "property.title", options: [{ value: "A", sources: [] }, { value: "", sources: [] }] },
      ]),
    ).toEqual({});
  });
});
