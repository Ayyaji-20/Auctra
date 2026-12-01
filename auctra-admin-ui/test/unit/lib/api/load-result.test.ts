import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { loadResult } from "@/lib/api/load-result";

const apiError = (status: number, message: string) =>
  new ApiError({ message, status, code: "X", retryable: false });

describe("loadResult", () => {
  it("flags a 404 even after the message is reworded", async () => {
    const result = await loadResult(async () => {
      throw apiError(404, "Property not found");
    }, "Unable to load.");
    expect(result).toMatchObject({
      ok: false,
      notFound: true,
      message: "We couldn't find this property.",
    });
  });

  it("does not treat other failures as not found", async () => {
    const result = await loadResult(async () => {
      throw apiError(503, "Search is temporarily unavailable");
    }, "Unable to load.");
    expect(result).toMatchObject({ ok: false, notFound: false });
  });
});
