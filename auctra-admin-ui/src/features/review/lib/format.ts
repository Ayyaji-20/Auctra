import type {
  ReviewCaseStatus,
  ReviewQueueItem,
} from "@/lib/api/types/review";

/** UI label for reviewCase.status — payload stays OPEN/APPROVED/…. */
export function reviewStatusLabel(status: ReviewCaseStatus) {
  if (status === "OPEN") {
    return "Pending review";
  }
  if (status === "APPROVED") {
    return "Approved";
  }
  if (status === "REJECTED") {
    return "Rejected";
  }
  return "Superseded";
}

export type CheckBadge = {
  key: string;
  label: string;
  tone:
    | "clean"
    | "blocking"
    | "warning"
    | "duplicate"
    | "conflict"
    | "update"
    | "recheck";
};

/** Badges for the queue Checks column — matches mock 09. */
export function checkBadges(item: ReviewQueueItem): CheckBadge[] {
  const badges: CheckBadge[] = [];
  const blocking = item.blockingCount ?? 0;
  const warnings = item.warningCount ?? 0;

  if (blocking > 0) {
    badges.push({
      key: "blocking",
      label: `${blocking} blocking`,
      tone: "blocking",
    });
  }
  if (warnings > 0) {
    badges.push({
      key: "warnings",
      label: `${warnings} warning${warnings === 1 ? "" : "s"}`,
      tone: "warning",
    });
  }
  if (item.hasPossibleDuplicate) {
    badges.push({
      key: "duplicate",
      label: "Possible duplicate",
      tone: "duplicate",
    });
  }
  if (badges.length === 0) {
    badges.push({ key: "clean", label: "Clean", tone: "clean" });
  }
  if (item.recrawlReset) {
    badges.unshift({ key: "recheck", label: "Re-check", tone: "recheck" });
  }
  if (item.caseType === "UPDATE") {
    badges.unshift({ key: "update", label: "Update", tone: "update" });
  }
  return badges;
}

/** @deprecated Use checkBadges for the queue table. */
export function checksLabel(item: ReviewQueueItem) {
  return checkBadges(item)[0]?.label ?? "Clean";
}

export function checkBadgeClassName(tone: CheckBadge["tone"]) {
  if (tone === "blocking") {
    return "bg-danger-surface text-error-700";
  }
  if (tone === "warning") {
    return "bg-warning-50 text-warning-700";
  }
  if (tone === "duplicate") {
    return "bg-violet-tag-50 text-violet-tag-700";
  }
  if (tone === "update") {
    return "bg-info-50 text-info-700";
  }
  if (tone === "recheck") {
    return "bg-error-50 text-error-700";
  }
  if (tone === "conflict") {
    return "bg-warning-50 text-warning-700";
  }
  return "bg-success-50 text-success-700";
}

/** Primary reference column for the review queue table. Shows the permanent Auctra ref (e.g. REV-000123).
 *  Falls back to the subject-key tail, then reviewCaseId — never the raw sourceRecordId. */
export function recordCodeLabel(item: ReviewQueueItem) {
  return (
    item.reviewReference ??
    recordCodeFromSubjectKey(item.reviewSubjectKey) ??
    item.reviewCaseId
  );
}

/** Display ref for a review case detail payload (headers, linked-auction tables). */
export function reviewCaseDisplayRef(reviewCase: {
  reviewReference?: string;
  reviewSubjectKey: string;
  id: string;
}) {
  return (
    reviewCase.reviewReference ??
    recordCodeFromSubjectKey(reviewCase.reviewSubjectKey) ??
    reviewCase.id
  );
}

/** Formats reservePrice + currency for the table. */
export function formatReserve(amount?: string, currency = "INR") {
  if (!amount) {
    return "—";
  }
  const value = Number(amount);
  if (!Number.isFinite(value)) {
    return `${currency} ${amount}`;
  }
  if (currency === "INR" && value >= 10_000_000) {
    return `₹${(value / 10_000_000).toFixed(2)} Cr`;
  }
  if (currency === "INR" && value >= 100_000) {
    return `₹${(value / 100_000).toFixed(1)} L`;
  }
  return `₹${value.toLocaleString("en-IN")}`;
}

/** Formats auctionStartsAt as date + relative days. */
export function formatAuctionCell(iso?: string | null) {
  if (!iso) {
    return { date: "—", relative: "" };
  }
  const start = new Date(iso);
  const date = start.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const days = Math.round((start.getTime() - Date.now()) / 86_400_000);
  if (days > 0) {
    return { date, relative: `in ${days} day${days === 1 ? "" : "s"}` };
  }
  if (days === 0) {
    return { date, relative: "today" };
  }
  return {
    date,
    relative: `${Math.abs(days)} day${days === -1 ? "" : "s"} ago`,
  };
}

/** The later of the latest crawl and when the case was opened (a crawl run can start hours before its records arrive). */
export function latestRunAt(item: {
  primaryObservedAt?: string | null;
  openedAt?: string | null;
}) {
  const times = [item.primaryObservedAt, item.openedAt].filter(
    (value): value is string => Boolean(value),
  );
  if (times.length === 0) return "";
  return times.reduce((latest, value) =>
    Date.parse(value) > Date.parse(latest) ? value : latest,
  );
}

/** Formats a crawl or case timestamp for the Received column. */
export function formatReceived(iso: string) {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Short clock time for the review header “Edits saved” line. */
export function formatSavedClock(iso: string) {
  return new Date(iso).toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Property title or a fallback when the live list omits projection fields. */
export function propertyTitleLabel(item: ReviewQueueItem) {
  return item.propertyTitle ?? item.reviewSubjectKey;
}

/** Last segment of reviewSubjectKey when it looks like a source record code. */
export function recordCodeFromSubjectKey(key: string) {
  const last = key.split(":").pop()?.trim();
  if (last && last.length <= 24) {
    return last;
  }
  return key.slice(0, 8);
}

const REVIEW_FIELD_PATH_HINTS: Array<{
  key: keyof import("@/features/review/lib/draft").ReviewDraftValues;
  hints: string[];
}> = [
  { key: "title", hints: ["title"] },
  { key: "description", hints: ["description"] },
  { key: "propertyType", hints: ["propertytype", "property.type"] },
  { key: "line1", hints: ["line1", "address.line"] },
  { key: "city", hints: ["address.city", ".city"] },
  { key: "state", hints: ["address.state", ".state"] },
  { key: "reserveAmount", hints: ["reserve"] },
  { key: "auctionStatus", hints: ["auctionstatus", "auction.status"] },
  { key: "auctionStartsAt", hints: ["auctionstarts", "startsAt", "startsat"] },
  { key: "facing", hints: ["facing"] },
];

/** Maps a validation error path to the matching review form field. */
export function fieldForPath(
  path: string,
): keyof import("@/features/review/lib/draft").ReviewDraftValues | undefined {
  const normalized = path.toLowerCase();
  return REVIEW_FIELD_PATH_HINTS.find((entry) =>
    entry.hints.some((hint) => normalized.includes(hint.toLowerCase())),
  )?.key;
}

/** Maps validation error codes onto the mock BLOCKING / WARNING labels. */
export function issueSeverity(code: string): "blocking" | "warning" {
  const upper = code.toUpperCase();
  if (upper.includes("MISSING") || upper.includes("REQUIRED")) {
    return "blocking";
  }
  return "warning";
}

/** Counts blocking validation issues for the review footer. */
export function countBlockingIssues(
  errors: Array<{ code: string; path?: string }> = [],
  excludeFields?: Set<string> | Array<string>,
): number {
  const excludeSet = excludeFields
    ? new Set(Array.from(excludeFields))
    : null;
  return errors.filter((error) => {
    if (excludeSet && error.path) {
      const field = fieldForPath(error.path);
      if (field && excludeSet.has(field)) {
        return false;
      }
    }
    return issueSeverity(error.code) === "blocking";
  }).length;
}

/** Formats an ISO timestamp for review form fields. */
export function formatDateTime(iso?: string | null) {
  if (!iso) {
    return "—";
  }
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Formats mergedDraft.property.area. */
export function formatArea(area?: { value?: string; unit?: string } | null) {
  if (!area?.value) {
    return "—";
  }
  return `${area.value}${area.unit ? ` ${area.unit}` : ""}`;
}

/** Formats document byteSize from the approval preview. */
export function formatBytes(value?: string) {
  const size = Number(value);
  if (!Number.isFinite(size) || size <= 0) {
    return "";
  }
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${Math.round(size / 1024)} KB`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
