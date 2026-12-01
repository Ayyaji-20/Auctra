import { describe, expect, it } from "vitest";
import {
  baankNetDetailUrlHash,
  baankNetListingUrl,
  resolveListingUrl,
} from "@/features/review/lib/source-url";

describe("baankNetDetailUrlHash", () => {
  it("matches BaankNet share URL hash for property 298890", () => {
    expect(baankNetDetailUrlHash("298890")).toBe(
      "583e9a99fae7d65ff7cc9ea6146b0cf11f1ff7c9",
    );
  });
});

describe("resolveListingUrl", () => {
  it("prefers stored hash URL", () => {
    const url =
      "https://baanknet.com/property-detail/298890/583e9a99fae7d65ff7cc9ea6146b0cf11f1ff7c9";
    expect(
      resolveListingUrl({
        sourceCode: "BAANKNET",
        sourceUrl: url,
        sourcePropertyId: "111",
      }),
    ).toBe(url);
  });

  it("upgrades legacy ID-only BaankNet URLs", () => {
    expect(
      resolveListingUrl({
        sourceCode: "BAANKNET",
        sourceUrl: "https://baanknet.com/property-detail/298890",
      }),
    ).toBe(
      "https://baanknet.com/property-detail/298890/583e9a99fae7d65ff7cc9ea6146b0cf11f1ff7c9",
    );
  });

  it("builds BaankNet url from listing id", () => {
    expect(
      resolveListingUrl({
        sourceCode: "BAANKNET",
        sourcePropertyId: "298890",
      }),
    ).toBe(
      "https://baanknet.com/property-detail/298890/583e9a99fae7d65ff7cc9ea6146b0cf11f1ff7c9",
    );
  });
});

describe("baankNetListingUrl", () => {
  it("rejects non-numeric ids", () => {
    expect(baankNetListingUrl("abc")).toBeNull();
  });
});
