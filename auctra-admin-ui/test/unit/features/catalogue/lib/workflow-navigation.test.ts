import { describe, expect, it, vi, beforeEach } from "vitest";

import { listCatalogueWorkflow } from "@/lib/api/resources/catalogue-workflow";
import { catalogueWorkflowNavigation } from "@/features/catalogue/lib/workflow-navigation";

vi.mock("@/lib/api/resources/catalogue-workflow", () => ({
  listCatalogueWorkflow: vi.fn(),
}));

const workflowPage = {
  items: [
    {
      id: "a",
      publicId: "prop-a",
      reviewCaseId: null,
      propertyPublicId: "prop-a",
    },
    {
      id: "b",
      publicId: "prop-b",
      reviewCaseId: null,
      propertyPublicId: "prop-b",
    },
  ],
  offset: 0,
  total: 2,
  limit: 20,
  nextCursor: null,
};

describe("catalogue workflow navigation", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses the filtered workflow page for position and neighboring links", async () => {
    vi.mocked(listCatalogueWorkflow).mockResolvedValue(workflowPage as never);

    const result = await catalogueWorkflowNavigation(
      "properties",
      "prop-b",
      "/admin/properties?tab=not-published&city=Pune&q=flat",
    );

    expect(listCatalogueWorkflow).toHaveBeenCalledWith(
      "properties",
      expect.objectContaining({ desk: "ready", city: "Pune", q: "flat" }),
    );
    expect(result).toEqual({
      current: 2,
      total: 2,
      previousHref: expect.stringContaining("prop-a"),
      nextHref: null,
    });
  });

  it("does not create navigation from an unrelated return path or absent record", async () => {
    expect(
      await catalogueWorkflowNavigation(
        "properties",
        "prop-a",
        "/admin/auctions",
      ),
    ).toBeNull();
    vi.mocked(listCatalogueWorkflow).mockResolvedValue({
      ...workflowPage,
      items: [],
    } as never);
    expect(
      await catalogueWorkflowNavigation(
        "properties",
        "missing",
        "/admin/properties",
      ),
    ).toBeNull();
  });
  it("uses the backend offset and returns to the last item of the previous page", async () => {
    vi.mocked(listCatalogueWorkflow)
      .mockResolvedValueOnce({
        ...workflowPage,
        offset: 20,
        total: 22,
      } as never)
      .mockResolvedValueOnce(workflowPage as never);
    const result = await catalogueWorkflowNavigation(
      "properties",
      "prop-a",
      "/admin/properties?cursor=second&cursorTrail=%5B%22%22%5D",
    );
    expect(result?.current).toBe(21);
    expect(result?.previousHref).toContain("prop-b");
    expect(
      vi.mocked(listCatalogueWorkflow).mock.calls[1][1]?.limit,
    ).toBeUndefined();
  });
});
