import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/properties/api/publications", () => ({
  archiveProperty: vi.fn(),
  publishProperty: vi.fn(),
  sendBackPropertyUpdate: vi.fn(),
  unpublishProperty: vi.fn(),
  editUnpublishedProperty: vi.fn(),
}));

import { ApiError } from "@/lib/api/errors";
import { sendBackPropertyUpdate } from "@/features/properties/api/publications";
import { sendBackPropertyUpdateAction } from "@/features/properties/actions";

beforeEach(() => {
  vi.mocked(sendBackPropertyUpdate).mockReset();
});

describe("publication action results", () => {
  it("marks a property version conflict as stale", async () => {
    vi.mocked(sendBackPropertyUpdate).mockImplementation(async () => {
      throw new ApiError({
        message: "Property version conflict",
        status: 409,
        code: "VERSION_CONFLICT",
        retryable: false,
      });
    });
    const result = await sendBackPropertyUpdateAction({
      propertyId: "p-1",
      publicId: "P-1",
      version: 2,
      note: "Check the locality",
    });
    expect(result).toMatchObject({
      ok: false,
      stale: true,
      message: "This listing was updated. Reload the page, then try again.",
    });
  });
});
