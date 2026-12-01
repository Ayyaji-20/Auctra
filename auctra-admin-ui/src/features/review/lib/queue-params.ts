import type {
  ReviewCaseListQuery,
  ReviewCaseStatus,
  ReviewCaseType,
  ReviewInbox,
  ReviewQueueChecksFilter,
  ReviewQueueSort,
  ReviewQueueView,
} from "@/lib/api/types/review";
import {
  myDraftsQuery,
  needsCorrectionQuery,
  stewardRejectedQuery,
  submittedForApprovalQuery,
  toReviewQuery,
} from "@/features/review/lib/queue-queries";

export type { ReviewQueueView };

const STATUSES: ReviewCaseStatus[] = [
  "OPEN",
  "APPROVED",
  "REJECTED",
  "SUPERSEDED",
];

const CASE_TYPES: ReviewCaseType[] = [
  "CREATE",
  "UPDATE",
  "REACTIVATION",
  "CROSS_SOURCE_ENRICHMENT",
];

const CHECKS_FILTERS: ReviewQueueChecksFilter[] = [
  "",
  "blocking",
  "warnings",
  "duplicate",
  "clean",
  "update",
  "new",
];

export type ReviewQueueParams = {
  sourceId: string;
  caseType: string;
  status: ReviewCaseStatus;
  inbox: ReviewInbox | "";
  view: ReviewQueueView | "";
  q: string;
  bankName: string;
  city: string;
  checks: ReviewQueueChecksFilter;
  auctionWithinDays: string;
  sort: ReviewQueueSort;
  cursor: string;
  /** Prior page cursors (oldest → newest) so Previous can walk back. */
  cursorTrail: string[];
};

/** Default queue tab is OPEN (API). UI copy says “To review”. */
export function defaultReviewStatus(): ReviewCaseStatus {
  return "OPEN";
}

function asStatus(value: string | undefined): ReviewCaseStatus {
  if (value && STATUSES.includes(value as ReviewCaseStatus)) {
    return value as ReviewCaseStatus;
  }
  return defaultReviewStatus();
}

function asCaseType(value: string): string {
  if (CASE_TYPES.includes(value as ReviewCaseType)) {
    return value;
  }
  return "";
}

function asInbox(value: string): ReviewInbox | "" {
  return value === "approval" ? "approval" : "";
}

function asView(value: string): ReviewQueueView | "" {
  if (
    value === "my-drafts" ||
    value === "needs-correction" ||
    value === "missing-from-source"
  ) {
    return value;
  }
  return "";
}

function asSort(value: string): ReviewQueueSort {
  return value === "auctionStartsAt" ? "auctionStartsAt" : "";
}

function asChecks(value: string): ReviewQueueChecksFilter {
  if (CHECKS_FILTERS.includes(value as ReviewQueueChecksFilter)) {
    return value as ReviewQueueChecksFilter;
  }
  return "";
}

function asCursorTrail(value: string): string[] {
  if (!value.trim()) {
    return [];
  }
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Reads URL searchParams into a typed queue query. */
export function parseQueueParams(
  searchParams: Record<string, string | string[] | undefined>,
): ReviewQueueParams {
  const read = (key: string) => {
    const value = searchParams[key];
    return typeof value === "string" ? value : "";
  };
  const inbox = asInbox(read("inbox"));
  const view = asView(read("view"));
  const cursor = read("cursor").trim();
  const cursorTrail = asCursorTrail(read("cursorTrail"));
  return {
    sourceId: read("sourceId").trim(),
    caseType: asCaseType(read("caseType").trim()),
    status:
      view === "my-drafts" ||
      view === "needs-correction" ||
      view === "missing-from-source"
        ? "OPEN"
        : asStatus(read("status") || undefined),
    inbox,
    view,
    q: read("q").trim(),
    bankName: read("bankName").trim(),
    city: read("city").trim(),
    checks: asChecks(read("checks").trim()),
    auctionWithinDays: read("auctionWithinDays").trim(),
    sort: asSort(read("sort").trim()),
    cursor,
    cursorTrail: cursor ? cursorTrail : [],
  };
}

/** Builds GET /reviewCases query params the API accepts. */
/** Filters shared by the queue list and its tab counts: everything except tab, sort and paging. */
export function queueFilterQuery(params: ReviewQueueParams): ReviewCaseListQuery {
  const auctionDays = params.auctionWithinDays
    ? Number.parseInt(params.auctionWithinDays, 10)
    : undefined;

  return {
    caseType: (params.checks === "update"
      ? "UPDATE"
      : params.checks === "new"
        ? "CREATE"
        : params.caseType || undefined) as ReviewCaseType | undefined,
    sourceId: params.sourceId || undefined,
    hasBlockingIssues:
      params.checks === "blocking"
        ? true
        : params.checks === "clean"
          ? false
          : undefined,
    hasWarnings:
      params.checks === "warnings"
        ? true
        : params.checks === "clean"
          ? false
          : undefined,
    hasPossibleDuplicate:
      params.checks === "duplicate"
        ? true
        : params.checks === "clean"
          ? false
          : undefined,
    auctionWithinDays:
      auctionDays && Number.isFinite(auctionDays) ? auctionDays : undefined,
    q: params.q || undefined,
    bankName: params.bankName || undefined,
    city: params.city || undefined,
  };
}

export function toListQuery(params: ReviewQueueParams): ReviewCaseListQuery {
  const base: ReviewCaseListQuery = {
    ...queueFilterQuery(params),
    sort: params.sort === "auctionStartsAt" ? "auctionStartsAt" : undefined,
    cursor: params.cursor || undefined,
  };

  if (params.inbox) {
    return { ...base, inbox: params.inbox };
  }
  if (params.view === "my-drafts") {
    return { ...base, ...myDraftsQuery() };
  }
  if (params.view === "needs-correction") {
    return { ...base, ...needsCorrectionQuery() };
  }
  if (params.status === "REJECTED") {
    return { ...base, ...stewardRejectedQuery() };
  }
  if (params.status === "APPROVED") {
    return { ...base, ...submittedForApprovalQuery() };
  }
  if (params.status === "SUPERSEDED") {
    return { ...base, status: "SUPERSEDED" };
  }

  return { ...base, ...toReviewQuery() };
}

function appendFilterParams(
  next: URLSearchParams,
  params: Partial<ReviewQueueParams>,
) {
  if (params.sourceId) {
    next.set("sourceId", params.sourceId);
  }
  if (params.caseType) {
    next.set("caseType", params.caseType);
  }
  if (params.q) {
    next.set("q", params.q);
  }
  if (params.bankName) {
    next.set("bankName", params.bankName);
  }
  if (params.city) {
    next.set("city", params.city);
  }
  if (params.checks) {
    next.set("checks", params.checks);
  }
  if (params.auctionWithinDays) {
    next.set("auctionWithinDays", params.auctionWithinDays);
  }
  if (params.sort === "auctionStartsAt") {
    next.set("sort", params.sort);
  }
}

/** Serializes queue state back to a URL query string. */
export function toQueueSearch(params: Partial<ReviewQueueParams>) {
  const next = new URLSearchParams();
  appendFilterParams(next, params);
  if (params.view) {
    next.set("view", params.view);
  } else if (params.inbox) {
    next.set("inbox", params.inbox);
  } else if (params.status && params.status !== defaultReviewStatus()) {
    next.set("status", params.status);
  }
  if (params.cursor) {
    next.set("cursor", params.cursor);
  }
  if (params.cursor && params.cursorTrail && params.cursorTrail.length > 0) {
    next.set("cursorTrail", params.cursorTrail.join(","));
  }
  const query = next.toString();
  return query ? `/admin/review?${query}` : "/admin/review";
}

/** Href for the next page, pushing the current cursor onto the trail. */
export function nextQueuePageHref(
  params: ReviewQueueParams,
  nextCursor: string,
) {
  const cursorTrail = params.cursor
    ? [...params.cursorTrail, params.cursor]
    : params.cursorTrail;
  return toQueueSearch({
    ...params,
    cursor: nextCursor,
    cursorTrail,
  });
}

/** Href for the previous page by popping the cursor trail. */
export function previousQueuePageHref(params: ReviewQueueParams) {
  if (!params.cursor) {
    return toQueueSearch({ ...params, cursor: "", cursorTrail: [] });
  }
  if (params.cursorTrail.length === 0) {
    return toQueueSearch({ ...params, cursor: "", cursorTrail: [] });
  }
  const cursorTrail = params.cursorTrail.slice(0, -1);
  const cursor = params.cursorTrail[params.cursorTrail.length - 1] ?? "";
  return toQueueSearch({ ...params, cursor, cursorTrail });
}

/** Zero-based index of the first row on this page (for “Showing X–Y”). */
export function queuePageStart(params: ReviewQueueParams, pageSize: number) {
  const pagesBefore =
    params.cursorTrail.length + (params.cursor ? 1 : 0);
  return pagesBefore * pageSize;
}

export function queueParamsFromReturnTo(returnTo: string) {
  const url = new URL(returnTo, "https://internal.invalid");

  if (url.pathname !== "/admin/review") {
    return null;
  }

  return parseQueueParams(
    Object.fromEntries(url.searchParams.entries()),
  );
}

