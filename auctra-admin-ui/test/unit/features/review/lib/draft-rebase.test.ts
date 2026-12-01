import { describe, expect, it } from "vitest";
import { correctionsFromDraft, draftFromRecord } from "@/features/review/lib/draft";
import { keepMyEdits, rebaseDraft } from "@/features/review/lib/draft-rebase";

const base = {
  ...draftFromRecord({}),
  title: "Flat in Pune",
  city: "Pune",
  description: "Two bedrooms",
};

describe("two editors on one listing", () => {
  // A and B open the same version; B saves a new title; A edited the city.
  const theirs = { ...base, title: "3BHK flat in Pune" };
  const mine = { ...base, city: "Mumbai" };

  it("flags the newer version instead of silently adopting it", () => {
    expect(rebaseDraft(base, mine, theirs)).toEqual({
      kind: "conflict",
      mine: ["city"],
      overlap: [],
    });
  });

  it("would have reverted B's title if A's edits were diffed against B's version", () => {
    expect(correctionsFromDraft(mine, theirs).property).toMatchObject({
      title: "Flat in Pune",
    });
  });

  it("keeping my edits sends only my field", () => {
    const rebased = keepMyEdits(base, mine, theirs);
    expect(rebased).toMatchObject({ title: "3BHK flat in Pune", city: "Mumbai" });
    const corrections = correctionsFromDraft(rebased, theirs);
    expect(corrections.property?.title).toBeUndefined();
    expect(corrections.property).toMatchObject({
      address: expect.objectContaining({ city: "Mumbai" }),
    });
  });

  it("lists fields both editors changed", () => {
    const bothTitle = { ...mine, title: "Flat, Pune" };
    expect(rebaseDraft(base, bothTitle, theirs)).toMatchObject({
      kind: "conflict",
      overlap: ["title"],
    });
  });

  it("adopts the newer version when I have no edits", () => {
    expect(rebaseDraft(base, base, theirs)).toEqual({
      kind: "adopt",
      values: theirs,
    });
  });

  it("keeps my edits when only versions moved (my own save, a sign-off)", () => {
    expect(rebaseDraft(base, mine, base)).toEqual({ kind: "keep" });
  });
});
