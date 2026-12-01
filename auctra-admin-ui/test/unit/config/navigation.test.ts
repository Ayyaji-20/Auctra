import { describe, expect, it } from "vitest";
import {
  getAdminNavSections,
  isAdminDetailRoute,
  isAdminNavActive,
} from "@/config/navigation";

describe("getAdminNavSections", () => {
  it("hides steward-only destinations for approve-only users", () => {
    const sections = getAdminNavSections(
      { review: 3 },
      {
        canReview: false,
        canApprove: true,
        canReadLeads: false,
        canAccessCatalogue: false,
      },
    );
    const items = sections.flatMap((section) => section.items);
    expect(items.map((item) => item.href)).toEqual([
      "/admin",
      "/admin/review?inbox=approval",
    ]);
    expect(
      items.find((item) => item.href.includes("inbox=approval"))?.label,
    ).toBe("Awaiting approval");
    expect(items.some((item) => item.href === "/admin/intervention")).toBe(
      false,
    );
    expect(items.some((item) => item.href === "/admin/users")).toBe(false);
  });

  it("shows needs intervention for reviewers", () => {
    const items = getAdminNavSections(
      { intervention: 4 },
      {
        canReview: true,
        canApprove: false,
        canReadLeads: false,
        canAccessCatalogue: false,
      },
    ).flatMap((section) => section.items);
    const intervention = items.find(
      (item) => item.href === "/admin/intervention",
    );

    expect(intervention).toMatchObject({
      label: "Needs intervention",
      icon: "intervention",
      badge: 4,
    });
  });

  it("keeps the review queue for reviewers and leads only when lead:read is set", () => {
    const sections = getAdminNavSections(
      { review: 2, intervention: 1 },
      {
        canReview: true,
        canApprove: false,
        canReadLeads: true,
        canAccessCatalogue: false,
      },
    );
    const hrefs = sections
      .flatMap((section) => section.items)
      .map((item) => item.href);
    expect(hrefs).toContain("/admin/review");
    expect(hrefs).toContain("/admin/intervention");
    expect(hrefs).toContain("/admin/unassigned-leads");
    expect(hrefs).not.toContain("/admin/publishing");
    expect(hrefs).not.toContain("/admin/properties");
    expect(hrefs).not.toContain("/admin/users");
  });

  it("limits candidate:review to the dashboard and review queue", () => {
    const hrefs = getAdminNavSections(
      { review: 12 },
      {
        canReview: true,
        canApprove: false,
        canReadLeads: false,
        canAccessCatalogue: false,
        canPublish: false,
        canManageAccess: false,
      },
    )
      .flatMap((section) => section.items)
      .map((item) => item.href);
    expect(hrefs).toEqual(["/admin", "/admin/review", "/admin/intervention"]);
  });

  it("shows properties for publishers and people for access managers", () => {
    const hrefs = getAdminNavSections(
      {},
      {
        canReview: true,
        canPublish: true,
        canManageAccess: true,
        canReadLeads: false,
      },
    )
      .flatMap((section) => section.items)
      .map((item) => item.href);
    expect(hrefs).toContain("/admin/properties");
    expect(hrefs).not.toContain("/admin/publishing");
    expect(
      getAdminNavSections({ properties: 4 }, { canPublish: true })
        .find((section) => section.id === "catalogue")
        ?.items.find((item) => item.href === "/admin/properties")?.badge,
    ).toBe(4);
    expect(hrefs).toContain("/admin/intervention");
    expect(hrefs).toContain("/admin/users");
    expect(hrefs).toContain("/admin/api-clients");
  });

  it("shows an auctions badge when the count is set", () => {
    const auctions = getAdminNavSections(
      { auctions: 7, properties: 7 },
      { canAccessCatalogue: true, canReview: true },
    )
      .flatMap((section) => section.items)
      .find((item) => item.href === "/admin/auctions");
    expect(auctions?.badge).toBe(7);
  });

  it("sends approve-only catalogue users to Properties instead of For approval", () => {
    const hrefs = getAdminNavSections(
      { review: 3 },
      {
        canReview: false,
        canApprove: true,
        canReadLeads: false,
        canAccessCatalogue: true,
      },
    )
      .flatMap((section) => section.items)
      .map((item) => item.href);
    expect(hrefs).toContain("/admin/properties");
    expect(hrefs).not.toContain("/admin/review?inbox=approval");
  });

  it("keeps a property detail page on Properties", () => {
    expect(
      isAdminNavActive(
        "/admin/properties/b1111111-1111-4111-8111-111111111111",
        "/admin/properties",
      ),
    ).toBe(true);
    expect(
      isAdminNavActive(
        "/admin/properties/b1111111-1111-4111-8111-111111111111",
        "/admin/auctions",
      ),
    ).toBe(false);
  });
});

describe("isAdminDetailRoute", () => {
  it("recognizes review queue, property, and auction detail pages", () => {
    // Review queue detail pages
    expect(isAdminDetailRoute("/admin/review/REV-001613")).toBe(true);
    expect(isAdminDetailRoute("/admin/review/REV-001613/")).toBe(true);

    // Property detail and case pages
    expect(isAdminDetailRoute("/admin/properties/PRP-000042")).toBe(true);
    expect(isAdminDetailRoute("/admin/properties/PRP-000042/")).toBe(true);
    expect(isAdminDetailRoute("/admin/properties/case/REV-001613")).toBe(true);
    expect(isAdminDetailRoute("/admin/properties/case/REV-001613/")).toBe(true);
    expect(isAdminDetailRoute("/admin/properties/PRP-000042/edit")).toBe(true);
    expect(isAdminDetailRoute("/admin/properties/PRP-000042/edit/")).toBe(true);

    // Auction detail and case pages
    expect(isAdminDetailRoute("/admin/auctions/AUC-000010")).toBe(true);
    expect(isAdminDetailRoute("/admin/auctions/AUC-000010/")).toBe(true);
    expect(isAdminDetailRoute("/admin/auctions/case/REV-001613")).toBe(true);
    expect(isAdminDetailRoute("/admin/auctions/case/REV-001613/")).toBe(true);
    expect(isAdminDetailRoute("/admin/auctions/AUC-000010/edit")).toBe(true);
  });

  it("returns false for standard list and dashboard pages", () => {
    expect(isAdminDetailRoute("/admin")).toBe(false);
    expect(isAdminDetailRoute("/admin/")).toBe(false);
    expect(isAdminDetailRoute("/admin/review")).toBe(false);
    expect(isAdminDetailRoute("/admin/properties")).toBe(false);
    expect(isAdminDetailRoute("/admin/auctions")).toBe(false);
    expect(isAdminDetailRoute("/admin/intervention")).toBe(false);
    expect(isAdminDetailRoute("/admin/unassigned-leads")).toBe(false);
    expect(isAdminDetailRoute("/admin/leads")).toBe(false);
    expect(isAdminDetailRoute("/admin/ground-staff")).toBe(false);
    expect(isAdminDetailRoute("/admin/bank-operators")).toBe(false);
    expect(isAdminDetailRoute("/admin/users")).toBe(false);
    expect(isAdminDetailRoute("/admin/reference-data")).toBe(false);
    expect(isAdminDetailRoute("/admin/api-clients")).toBe(false);
  });
});
