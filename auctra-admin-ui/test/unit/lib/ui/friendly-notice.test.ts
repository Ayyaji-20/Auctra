import { describe, expect, it } from "vitest";
import { friendlyNotice } from "@/lib/ui/friendly-notice";

describe("friendlyNotice", () => {
  it("rewrites system wording into a notice a reviewer can act on", () => {
    expect(friendlyNotice("Candidate version conflict")).toBe(
      "This listing was updated. Reload the page, then try again.",
    );
    expect(friendlyNotice("Insufficient permissions")).toBe(
      "You don't have permission to do that.",
    );
    expect(friendlyNotice("Review subjects are not initialized")).toBe(
      "This listing isn't ready to approve yet. Send it back so it can be submitted again.",
    );
    expect(friendlyNotice("Storage upload failed (502).")).toBe(
      "Couldn't upload the file. Try again.",
    );
    expect(friendlyNotice("Decision REQUEST_CHANGES saved.")).toBe(
      "Sent back for changes.",
    );
  });

  it("leaves copy that is already plain", () => {
    expect(friendlyNotice("Sent for approval.")).toBe("Sent for approval.");
    expect(friendlyNotice("Saved.")).toBe("Saved.");
  });
});
