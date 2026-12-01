import { describe, expect, it } from "vitest";
import { resolveReturnTo, withReturnTo } from "@/lib/navigation/return-to";

describe("return-to navigation", () => {
  it("preserves list filters and cursor in a detail link", () => {
    expect(
      withReturnTo(
        "/admin/review/case-1",
        "/admin/review?q=Kothrud&status=REJECTED&cursor=page-2",
      ),
    ).toBe(
      "/admin/review/case-1?returnTo=%2Fadmin%2Freview%3Fq%3DKothrud%26status%3DREJECTED%26cursor%3Dpage-2",
    );
  });

  it("adds the return URL without dropping existing detail query params", () => {
    expect(
      withReturnTo(
        "/admin/properties/prop-1?desk=ready",
        "/admin/properties?desk=ready&cursor=page-2",
      ),
    ).toBe(
      "/admin/properties/prop-1?desk=ready&returnTo=%2Fadmin%2Fproperties%3Fdesk%3Dready%26cursor%3Dpage-2",
    );
  });

  it("accepts only same-app admin return paths", () => {
    expect(
      resolveReturnTo("/admin/properties?tab=rejected&q=Hardoi", "/admin"),
    ).toBe("/admin/properties?tab=rejected&q=Hardoi");
    expect(resolveReturnTo("//outside.example/path", "/admin/review")).toBe(
      "/admin/review",
    );
    expect(resolveReturnTo("/login", "/admin/review")).toBe("/admin/review");
    expect(resolveReturnTo("/admin/%2e%2e/login", "/admin/review")).toBe(
      "/admin/review",
    );
    expect(resolveReturnTo("/admin\\\\outside.example", "/admin/review")).toBe(
      "/admin/review",
    );
  });
});
