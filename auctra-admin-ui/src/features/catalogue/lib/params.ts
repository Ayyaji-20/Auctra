import type { WebsiteState } from "@/lib/api/types/catalogue";
import type { AuctionStatus } from "@/lib/api/types/review";

const WEBSITE_STATES: WebsiteState[] = [
  "NOT_PUBLISHED",
  "PUBLISHED",
  "REMOVED",
];

const PROPERTY_SORTS = ["updatedAt", "nextAuctionAt"] as const;
const AUCTION_SORTS = ["auctionStartsAt", "updatedAt"] as const;
const AUCTION_STATUSES: AuctionStatus[] = [
  "DRAFT",
  "SCHEDULED",
  "OPEN",
  "CLOSED",
  "CANCELLED",
];

export const PROPERTY_TABS = [
  "all",
  "awaiting",
  "not-published",
  "published",
  "removed",
  "archived",
  "rejected",
] as const;

export const AUCTION_TABS = PROPERTY_TABS;

export type PropertyCatalogueTab = (typeof PROPERTY_TABS)[number];
export type AuctionCatalogueTab = (typeof AUCTION_TABS)[number];

export type PropertyCatalogueParams = {
  tab: PropertyCatalogueTab;
  q: string;
  city: string;
  propertyType: string;
  bankName: string;
  websiteState: WebsiteState | "";
  sort: "updatedAt" | "nextAuctionAt";
  cursor: string;
  cursorTrail: string[];
};

export type AuctionCatalogueParams = {
  tab: AuctionCatalogueTab;
  q: string;
  auctionDateFrom: string;
  auctionDateTo: string;
  bankName: string;
  city: string;
  platform: string;
  status: AuctionStatus | "";
  sort: "auctionStartsAt" | "updatedAt";
  cursor: string;
  cursorTrail: string[];
};

function read(
  searchParams: Record<string, string | string[] | undefined>,
  key: string,
) {
  const value = searchParams[key];
  return typeof value === "string" ? value.trim() : "";
}

function asWebsiteState(value: string): WebsiteState | "" {
  return WEBSITE_STATES.includes(value as WebsiteState)
    ? (value as WebsiteState)
    : "";
}

function asAuctionStatus(value: string): AuctionStatus | "" {
  return AUCTION_STATUSES.includes(value as AuctionStatus)
    ? (value as AuctionStatus)
    : "";
}

function asPropertyTab(value: string): PropertyCatalogueTab {
  return PROPERTY_TABS.includes(value as PropertyCatalogueTab)
    ? (value as PropertyCatalogueTab)
    : "all";
}

function asAuctionTab(value: string): AuctionCatalogueTab {
  if (value === "pending") {
    return "awaiting";
  }
  if (value === "needs-correction") {
    return "all";
  }
  return AUCTION_TABS.includes(value as AuctionCatalogueTab)
    ? (value as AuctionCatalogueTab)
    : "all";
}

function parseCursorTrail(value: string): string[] {
  if (!value) return [];
  try {
    const trail: unknown = JSON.parse(value);
    if (
      Array.isArray(trail) &&
      trail.every((cursor) => typeof cursor === "string")
    )
      return trail;
  } catch {
    // Accept existing cursor-trail bookmarks.
  }
  return value.split(",");
}

/** Reads URL searchParams for the properties catalogue. */
export function parsePropertyCatalogueParams(
  searchParams: Record<string, string | string[] | undefined>,
): PropertyCatalogueParams {
  const sort = read(searchParams, "sort");
  const desk = read(searchParams, "desk");
  const legacyTabs: Record<string, PropertyCatalogueTab> = {
    ready: "not-published",
    unpublished: "removed",
    published: "published",
    archived: "archived",
    all: "all",
  };
  const tab = asPropertyTab(
    read(searchParams, "tab") || legacyTabs[desk] || "",
  );
  const trailString = read(searchParams, "cursorTrail");
  return {
    tab,
    q: read(searchParams, "q"),
    city: read(searchParams, "city"),
    propertyType: read(searchParams, "propertyType"),
    bankName: read(searchParams, "bankName"),
    websiteState: asWebsiteState(read(searchParams, "websiteState")),
    sort: PROPERTY_SORTS.includes(sort as PropertyCatalogueParams["sort"])
      ? (sort as PropertyCatalogueParams["sort"])
      : "updatedAt",
    cursor: read(searchParams, "cursor"),
    cursorTrail: parseCursorTrail(trailString),
  };
}

/** Reads URL searchParams for the auctions catalogue. */
export function parseAuctionCatalogueParams(
  searchParams: Record<string, string | string[] | undefined>,
): AuctionCatalogueParams {
  const sort = read(searchParams, "sort");
  const trailString = read(searchParams, "cursorTrail");
  return {
    tab: asAuctionTab(read(searchParams, "tab")),
    q: read(searchParams, "q"),
    auctionDateFrom: read(searchParams, "auctionDateFrom"),
    auctionDateTo: read(searchParams, "auctionDateTo"),
    bankName: read(searchParams, "bankName"),
    city: read(searchParams, "city"),
    platform: read(searchParams, "platform"),
    status: asAuctionStatus(
      read(searchParams, "status") ||
        (
          {
            scheduled: "SCHEDULED",
            closed: "CLOSED",
            withdrawn: "CANCELLED",
          } as Record<string, string>
        )[read(searchParams, "tab")] ||
        "",
    ),
    sort: AUCTION_SORTS.includes(sort as AuctionCatalogueParams["sort"])
      ? (sort as AuctionCatalogueParams["sort"])
      : "auctionStartsAt",
    cursor: read(searchParams, "cursor"),
    cursorTrail: parseCursorTrail(trailString),
  };
}

function append(next: URLSearchParams, entries: Record<string, string>) {
  for (const [key, value] of Object.entries(entries)) {
    if (value) {
      next.set(key, value);
    }
  }
}

/** Serializes property catalogue filters back to a URL. */
export function toPropertySearch(params: Partial<PropertyCatalogueParams>) {
  const next = new URLSearchParams();
  append(next, {
    tab: params.tab && params.tab !== "all" ? params.tab : "",
    q: params.q ?? "",
    city: params.city ?? "",
    propertyType: params.propertyType ?? "",
    bankName: params.bankName ?? "",
    websiteState: params.websiteState ?? "",
    sort: params.sort && params.sort !== "updatedAt" ? params.sort : "",
    cursor: params.cursor ?? "",
  });
  if (params.cursor && params.cursorTrail && params.cursorTrail.length > 0) {
    next.set("cursorTrail", JSON.stringify(params.cursorTrail));
  }
  const query = next.toString();
  return query ? `/admin/properties?${query}` : "/admin/properties";
}

/** Serializes auction catalogue filters back to a URL. */
export function toAuctionSearch(params: Partial<AuctionCatalogueParams>) {
  const next = new URLSearchParams();
  append(next, {
    tab: params.tab && params.tab !== "all" ? params.tab : "",
    q: params.q ?? "",
    auctionDateFrom: params.auctionDateFrom ?? "",
    auctionDateTo: params.auctionDateTo ?? "",
    bankName: params.bankName ?? "",
    city: params.city ?? "",
    platform: params.platform ?? "",
    status: params.status ?? "",
    sort: params.sort && params.sort !== "auctionStartsAt" ? params.sort : "",
    cursor: params.cursor ?? "",
  });
  if (params.cursor && params.cursorTrail && params.cursorTrail.length > 0) {
    next.set("cursorTrail", JSON.stringify(params.cursorTrail));
  }
  const query = next.toString();
  return query ? `/admin/auctions?${query}` : "/admin/auctions";
}

export function nextPropertyPageHref(
  params: PropertyCatalogueParams,
  nextCursor: string,
) {
  const cursorTrail = [...params.cursorTrail, params.cursor];
  return toPropertySearch({
    ...params,
    cursor: nextCursor,
    cursorTrail,
  });
}

export function previousPropertyPageHref(params: PropertyCatalogueParams) {
  if (!params.cursor || params.cursorTrail.length === 0) {
    return toPropertySearch({ ...params, cursor: "", cursorTrail: [] });
  }
  const cursorTrail = params.cursorTrail.slice(0, -1);
  const cursor = params.cursorTrail[params.cursorTrail.length - 1] ?? "";
  return toPropertySearch({ ...params, cursor, cursorTrail });
}

export function nextAuctionPageHref(
  params: AuctionCatalogueParams,
  nextCursor: string,
) {
  const cursorTrail = [...params.cursorTrail, params.cursor];
  return toAuctionSearch({
    ...params,
    cursor: nextCursor,
    cursorTrail,
  });
}

export function previousAuctionPageHref(params: AuctionCatalogueParams) {
  if (!params.cursor || params.cursorTrail.length === 0) {
    return toAuctionSearch({ ...params, cursor: "", cursorTrail: [] });
  }
  const cursorTrail = params.cursorTrail.slice(0, -1);
  const cursor = params.cursorTrail[params.cursorTrail.length - 1] ?? "";
  return toAuctionSearch({ ...params, cursor, cursorTrail });
}
