import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextApprovalHref } from "@/features/approval/next-approval-action";
import { listCatalogueWorkflow } from "@/lib/api/resources/catalogue-workflow";
import type { WorkflowPage } from "@/lib/api/resources/catalogue-workflow";
vi.mock("@/lib/api/resources/catalogue-workflow", () => ({
  listCatalogueWorkflow: vi.fn(),
}));
beforeEach(() => vi.resetAllMocks());
describe("next pending approval", () => {
  it.each(["properties", "auctions"])(
    "loads a remaining %s review with the same filters",
    async (section) => {
      vi.mocked(listCatalogueWorkflow).mockResolvedValue({
        items: [
          { source: "review", reviewCaseId: "current" },
          { source: "review", reviewCaseId: "next" },
        ],
      } as WorkflowPage);
      const href = await nextApprovalHref(
        "/admin/" + section + "?tab=awaiting&city=Pune",
        "current",
      );
      expect(listCatalogueWorkflow).toHaveBeenCalledWith(
        section,
        expect.objectContaining({
          desk: "awaiting",
          city: "Pune",
          cursor: undefined,
        }),
      );
      const url = new URL(href, "https://test.invalid");
      expect(url.pathname).toBe("/admin/" + section + "/case/next");
      expect(url.searchParams.get("returnTo")).toContain("city=Pune");
      expect(url.searchParams.get("returnTo")).toContain("tab=awaiting");
    },
  );
  it("returns to the table when no other pending review remains", async () => {
    vi.mocked(listCatalogueWorkflow).mockResolvedValue({
      items: [],
    } as unknown as WorkflowPage);
    const href = await nextApprovalHref(
      "/admin/properties?tab=awaiting&cursor=old",
      "current",
    );
    expect(href).toBe("/admin/properties?tab=awaiting");
  });
  it("does not follow an external return URL", async () => {
    vi.mocked(listCatalogueWorkflow).mockResolvedValue({
      items: [],
    } as unknown as WorkflowPage);
    expect(await nextApprovalHref("https://evil.invalid/", "current")).toBe(
      "/admin/properties?tab=awaiting",
    );
  });
});
