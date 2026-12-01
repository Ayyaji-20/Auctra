"use server";
import { listCatalogueWorkflow } from "@/lib/api/resources/catalogue-workflow";
import {
  parseAuctionCatalogueParams,
  parsePropertyCatalogueParams,
  toAuctionSearch,
  toPropertySearch,
} from "@/features/catalogue/lib/params";
import { workflowHref, workflowQuery } from "@/features/catalogue/lib/workflow";
import { resolveReturnTo } from "@/lib/navigation/return-to";

export async function nextApprovalHref(
  returnTo: string,
  currentCaseId: string,
): Promise<string> {
  const safeReturn = resolveReturnTo(
    returnTo,
    "/admin/properties?tab=awaiting",
  );
  const url = new URL(safeReturn, "https://internal.invalid");
  if (
    url.pathname !== "/admin/properties" &&
    url.pathname !== "/admin/auctions"
  )
    return safeReturn;
  const section =
    url.pathname === "/admin/auctions" ? "auctions" : "properties";
  const raw = Object.fromEntries(url.searchParams);
  const params =
    section === "properties"
      ? parsePropertyCatalogueParams(raw)
      : parseAuctionCatalogueParams(raw);
  params.tab = "awaiting";
  params.cursor = "";
  params.cursorTrail = [];
  const listHref =
    section === "properties"
      ? toPropertySearch(
          params as ReturnType<typeof parsePropertyCatalogueParams>,
        )
      : toAuctionSearch(
          params as ReturnType<typeof parseAuctionCatalogueParams>,
        );
  const page = await listCatalogueWorkflow(section, {
    ...workflowQuery(params),
    limit: "2",
  });
  const next = page.items.find((item) => item.reviewCaseId !== currentCaseId);
  return next ? workflowHref(next, section, listHref) : listHref;
}
