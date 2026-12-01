import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import { ApiError } from "@/lib/api/errors";
import { publishProperty } from "@/features/properties/api/publications";

vi.mock("@/lib/api/authenticated-request", () => ({
  apiRequestAuthed: vi.fn(),
}));
const request = vi.mocked(apiRequestAuthed);

beforeEach(() => {
  request.mockReset();
});

describe("single pair publication resource", () => {
  it("sends one publication request with both property and review-case versions", async () => {
    const reviewCase = { id: "case-123", version: 8 };
    const result = {
      propertyId: "property-123",
      publicId: "public-123",
      status: "ACTIVE",
      version: 5,
    };
    request.mockResolvedValue(result);
    await expect(publishProperty("property-123", 4, reviewCase)).resolves.toBe(
      result,
    );
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "/api/v1/operations/properties/property-123/publication",
      { method: "POST", body: { action: "PUBLISH", version: 4, reviewCase } },
    );
  });
  it("preserves the legacy request without inventing review-case context", async () => {
    request.mockResolvedValue({});
    await publishProperty("legacy-property", 1);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "/api/v1/operations/properties/legacy-property/publication",
      { method: "POST", body: { action: "PUBLISH", version: 1 } },
    );
  });
  it("does not discard stale context or split a rejected request into separate publishes", async () => {
    const error = new ApiError({
      status: 409,
      code: "REVIEW_CASE_PUBLICATION_CONTEXT_CONFLICT",
      message: "Reload this approval",
      retryable: false,
      requestId: "request-123",
    });
    request.mockRejectedValue(error);
    const reviewCase = { id: "case-123", version: 2 };
    await expect(publishProperty("property-123", 4, reviewCase)).rejects.toBe(
      error,
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]?.body).toEqual({
      action: "PUBLISH",
      version: 4,
      reviewCase,
    });
  });
});
