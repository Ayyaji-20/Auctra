import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { friendlyError } from "@/lib/ui/friendly-notice";

const apiError = (code: string, message: string) =>
  new ApiError({ message, status: 409, code, retryable: false });

describe("friendlyError", () => {
  it("prefers wording for the exact message", () => {
    expect(
      friendlyError(
        apiError("VERSION_CONFLICT", "Approval cycle changed or already completed"),
        "x",
      ),
    ).toBe("This review already moved on. Reload the page.");
  });

  it("falls back to wording for the code when the message is new", () => {
    expect(
      friendlyError(apiError("VERSION_CONFLICT", "Some new conflict text"), "x"),
    ).toBe("This listing was updated. Reload the page, then try again.");
  });

  it("keeps the API text when neither is known, and uses the fallback for other errors", () => {
    expect(friendlyError(apiError("NEW_RULE", "Explains the rule"), "x")).toBe(
      "Explains the rule",
    );
    expect(friendlyError(new Error("boom"), "Couldn't save.")).toBe(
      "Couldn't save.",
    );
  });
});
