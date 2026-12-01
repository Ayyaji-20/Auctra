import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import { ApiError } from "@/lib/api/errors";
import { isPhotoAsset } from "@/lib/documents";
import type { Paginated } from "@/lib/api/types/common";
import type {
  ReviewCaseDetail,
  ReviewCaseListFacets,
  ReviewCaseListQuery,
  ReviewContribution,
  ReviewQueueItem,
} from "@/lib/api/types/review";

export type ReviewCaseListResult = Paginated<ReviewQueueItem> & {
  facets?: ReviewCaseListFacets;
};

function boolParam(value: boolean | undefined) {
  if (value === undefined) {
    return undefined;
  }
  return value ? "true" : "false";
}

/** The queue filters, shared by the list and its prev/next navigation so both see the same cases. */
function reviewCaseFilterParams(query: ReviewCaseListQuery) {
  return {
    status: query.inbox || query.view ? undefined : query.status,
    caseType: query.caseType,
    sourceId: query.sourceId,
    inbox: query.inbox,
    view: query.view,
    q: query.q,
    bankName: query.bankName,
    city: query.city,
    propertyType: query.propertyType,
    hasBlockingIssues: boolParam(query.hasBlockingIssues),
    hasWarnings: boolParam(query.hasWarnings),
    hasPossibleDuplicate: boolParam(query.hasPossibleDuplicate),
    auctionWithinDays:
      query.auctionWithinDays != null
        ? String(query.auctionWithinDays)
        : undefined,
    sort: query.sort || undefined,
    primaryCandidateStatus: query.primaryCandidateStatus,
    hasCanonicalProperty: boolParam(query.hasCanonicalProperty),
    hasRequestedChanges: boolParam(query.hasRequestedChanges),
    hasApprovalSteps: boolParam(query.hasApprovalSteps),
  };
}

/** Loads GET /api/v1/operations/reviewCases. */
export async function listReviewCases(
  query: ReviewCaseListQuery = {},
): Promise<ReviewCaseListResult> {
  return apiRequestAuthed<ReviewCaseListResult>(
    "/api/v1/operations/reviewCases",
    {
      searchParams: {
        ...reviewCaseFilterParams(query),
        includeFacets: query.includeFacets ? "true" : undefined,
        cursor: query.cursor,
        limit: query.limit,
      },
    },
  );
}

export type ReviewCaseNavigationResult = {
  current: number | null;
  total: number;
  previous: { reviewCaseId: string; reviewReference?: string } | null;
  next: { reviewCaseId: string; reviewReference?: string } | null;
};

/** Loads GET /api/v1/operations/reviewCases/:id/navigation. */
export async function getReviewCaseNavigation(
  id: string,
  query: ReviewCaseListQuery = {},
): Promise<ReviewCaseNavigationResult> {
  return apiRequestAuthed<ReviewCaseNavigationResult>(
    `/api/v1/operations/reviewCases/${encodeURIComponent(id)}/navigation`,
    {
      searchParams: reviewCaseFilterParams(query),
    },
  );
}

type ReviewCaseDetailRaw = ReviewCaseDetail;

/** Newest queued crawl. Candidates arrive oldest-first, so the first row is not the latest run. */
function latestContribution(
  contributions: ReviewContribution[] | undefined,
): ReviewContribution | null {
  if (!contributions?.length) return null;
  const queued = contributions.filter(
    (item) => item.queueDisposition === "QUEUE",
  );
  const pool = queued.length > 0 ? queued : contributions;
  return pool.reduce((best, item) => {
    const bestTime = Date.parse(best.observedAt ?? "");
    const itemTime = Date.parse(item.observedAt ?? "");
    if (Number.isNaN(itemTime)) return best;
    if (Number.isNaN(bestTime) || itemTime >= bestTime) return item;
    return best;
  });
}

export function normalizeReviewCaseDetail(
  raw: ReviewCaseDetailRaw,
): ReviewCaseDetail {
  const documents = (raw.documents ?? []).map((doc) => ({
    sourceReferences: doc.sourceReferences ?? null,
    checksumSha256: doc.checksumSha256 ?? "",
    documentType: doc.documentType ?? doc.kind ?? "",
    originalFilename: doc.originalFilename ?? doc.fileName ?? "Document",
    mimeType: doc.mimeType ?? "",
    byteSize: doc.byteSize ?? "",
    defaultIsPublic: doc.defaultIsPublic ?? false,
    sourceOrigin: doc.sourceOrigin ?? "SCRAPED",
    sourceLabel: doc.sourceLabel ?? "Scraped",
    url: doc.url ?? null,
    fileName: doc.originalFilename ?? doc.fileName ?? "Document",
    kind: doc.documentType ?? doc.kind ?? "",
  }));
  const images =
    raw.images && raw.images.length > 0
      ? raw.images.map((image) => ({
          ...image,
          checksumSha256: image.checksumSha256,
        }))
      : documents
          .filter(isPhotoAsset)
          .map((doc) => ({
            fileName: doc.originalFilename,
            label: doc.sourceLabel ?? "Scraped",
            url: doc.url,
            checksumSha256: doc.checksumSha256,
          }));
  const contribution =
    latestContribution(raw.contributions) ?? raw.contributions?.[0];
  const effective =
    raw.contributions?.find((item) => item.queueDisposition === "QUEUE")
      ?.effective ?? contribution?.effective;
  const mergedDraft = raw.mergedDraft ?? {};
  return {
    ...raw,
    mergedDraft: {
      ...effective,
      ...mergedDraft,
      property: mergedDraft.property ?? effective?.property,
      auction: mergedDraft.auction ?? effective?.auction,
    },
    validationErrors: raw.validationErrors ?? [],
    possibleMatches: raw.possibleMatches ?? [],
    documents,
    images,
    source: {
      sourceCode: contribution?.sourceCode ?? null,
      sourceId: contribution?.sourceId ?? null,
      sourceUrl: contribution?.sourceUrl ?? null,
      observedAt: contribution?.observedAt ?? null,
      sourcePropertyId:
        mergedDraft.sourcePropertyId ?? effective?.sourcePropertyId ?? null,
    },
    approval: raw.approval ?? {
      cycle: 0,
      submittedForApprovalAt: null,
      items: [],
    },
  };
}

/** PATCH /api/v1/operations/candidates/:id */
export async function correctCandidate(
  id: string,
  body: {
    version: number;
    reasonCode: "DATA_FIX" | "FORMAT_FIX" | "MISSING_FIELD" | "OTHER";
    reasonNote?: string;
    corrections: {
      assetClass?: string | null;
      property?: Record<string, unknown>;
      auction?: Record<string, unknown>;
    };
  },
) {
  return apiRequestAuthed<{ candidate: { id: string; version: number } }>(
    `/api/v1/operations/candidates/${encodeURIComponent(id)}`,
    { method: "PATCH", body },
  );
}

export async function submitReviewCase(
  id: string,
  body: { version: number; reasonNote?: string },
) {
  return apiRequestAuthed<ReviewCaseDetail>(
    `/api/v1/operations/reviewCases/${encodeURIComponent(id)}/submit`,
    { method: "POST", body },
  );
}

export async function decideReviewCase(
  id: string,
  body: {
    version: number;
    decision: "APPROVE" | "REJECT" | "REQUEST_CHANGES";
    reasonNote?: string;
    reasonCode?: string;
    groupId?: string;
  },
) {
  return apiRequestAuthed<ReviewCaseDetail>(
    `/api/v1/operations/reviewCases/${encodeURIComponent(id)}/decisions`,
    { method: "POST", body },
  );
}

/** Loads GET /api/v1/operations/reviewCases/:id. */
export async function getReviewCase(id: string): Promise<ReviewCaseDetail> {
  const raw = await apiRequestAuthed<ReviewCaseDetail>(
    `/api/v1/operations/reviewCases/${encodeURIComponent(id)}`,
  );
  if (!raw?.reviewCase) {
    throw new ApiError({
      message: "We couldn't find this listing.",
      status: 404,
      code: "NOT_FOUND",
      retryable: false,
    });
  }
  return normalizeReviewCaseDetail(raw);
}

