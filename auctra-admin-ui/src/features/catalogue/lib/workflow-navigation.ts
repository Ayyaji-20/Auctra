import { listCatalogueWorkflow } from "@/lib/api/resources/catalogue-workflow";
import type { WorkflowSection } from "@/lib/api/resources/catalogue-workflow";
import {
  parseAuctionCatalogueParams,
  parsePropertyCatalogueParams,
  nextAuctionPageHref,
  nextPropertyPageHref,
  previousAuctionPageHref,
  previousPropertyPageHref,
  toAuctionSearch,
  toPropertySearch,
  type AuctionCatalogueParams,
  type PropertyCatalogueParams,
} from "@/features/catalogue/lib/params";
import {
  workflowHref,
  workflowQuery,
  workflowPageOffset,
} from "@/features/catalogue/lib/workflow";
import type { RecordNavigation } from "@/lib/navigation/record-navigation";

function searchParamsFromUrl(value: URL) {
  return Object.fromEntries(value.searchParams.entries());
}

function workflowItemMatches(
  item: {
    publicId: string | null;
    reviewCaseId: string | null;
  },
  id: string,
) {
  return item.publicId === id || item.reviewCaseId === id;
}

async function buildCatalogueWorkflowNavigation(
  section: WorkflowSection,
  currentId: string,
  returnTo: string,
): Promise<RecordNavigation | null> {
  const listUrl = new URL(returnTo, "https://internal.invalid");
  if (listUrl.pathname !== `/admin/${section}`) return null;

  const raw = searchParamsFromUrl(listUrl);
  const isProperties = section === "properties";
  const params = isProperties
    ? parsePropertyCatalogueParams(raw)
    : parseAuctionCatalogueParams(raw);
  const page = await listCatalogueWorkflow(section, workflowQuery(params));
  const index = page.items.findIndex((item) =>
    workflowItemMatches(item, currentId),
  );
  if (index < 0) return null;

  const rowHref = (item: (typeof page.items)[number], pageHref: string) =>
    workflowHref(item, section, pageHref);
  const pageHref = isProperties
    ? toPropertySearch(params as PropertyCatalogueParams)
    : toAuctionSearch(params as AuctionCatalogueParams);
  let previousHref =
    index > 0 ? rowHref(page.items[index - 1], pageHref) : null;
  let nextHref =
    index < page.items.length - 1
      ? rowHref(page.items[index + 1], pageHref)
      : null;

  if (!previousHref && params.cursor && params.cursorTrail.length) {
    const previousUrl = isProperties
      ? previousPropertyPageHref(params as PropertyCatalogueParams)
      : previousAuctionPageHref(params as AuctionCatalogueParams);
    const previousParams = isProperties
      ? parsePropertyCatalogueParams(
          searchParamsFromUrl(new URL(previousUrl, "https://internal.invalid")),
        )
      : parseAuctionCatalogueParams(
          searchParamsFromUrl(new URL(previousUrl, "https://internal.invalid")),
        );
    const previousPage = await listCatalogueWorkflow(
      section,
      workflowQuery(previousParams),
    );
    const item = previousPage.items.at(-1);
    if (item) previousHref = rowHref(item, previousUrl);
  }

  if (!nextHref && page.nextCursor) {
    const nextUrl = isProperties
      ? nextPropertyPageHref(params as PropertyCatalogueParams, page.nextCursor)
      : nextAuctionPageHref(params as AuctionCatalogueParams, page.nextCursor);
    const nextParams = isProperties
      ? parsePropertyCatalogueParams(
          searchParamsFromUrl(new URL(nextUrl, "https://internal.invalid")),
        )
      : parseAuctionCatalogueParams(
          searchParamsFromUrl(new URL(nextUrl, "https://internal.invalid")),
        );
    const nextPage = await listCatalogueWorkflow(section, {
      ...workflowQuery(nextParams),
      limit: "1",
    });
    const item = nextPage.items[0];
    if (item) nextHref = rowHref(item, nextUrl);
  }

  const offset = workflowPageOffset(page, params);
  return {
    current: offset === undefined ? undefined : offset + index + 1,
    total: page.total ?? null,
    previousHref,
    nextHref,
  };
}

export async function catalogueWorkflowNavigation(
  section: WorkflowSection,
  currentId: string,
  returnTo: string,
): Promise<RecordNavigation | null> {
  try {
    return await buildCatalogueWorkflowNavigation(section, currentId, returnTo);
  } catch {
    return null;
  }
}
