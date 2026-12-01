import type { UnionFieldValue } from "@/lib/api/types/catalogue";
import type { ReviewCaseDetail } from "@/lib/api/types/review";
import type { ReviewCaseApprovalWorkspace } from "@/lib/api/types/approval";
import { draftFromRecord, type ReviewDraftValues } from "@/features/review/lib/draft";
import { formatDateTime } from "@/features/review/lib/format";

export type FieldChange = {
  field: keyof ReviewDraftValues;
  label: string;
  previous: string;
  current: string;
};

const LABELS: Partial<Record<keyof ReviewDraftValues, string>> = {
  line1: "Address line 1",
  postalCode: "PIN code",
  areaValue: "Area",
  builtUpValue: "Built-up area",
  carpetValue: "Carpet area",
  pricePerSqFeet: "Price per sq ft",
  isLoanAvailable: "Loan availability",
  generalOfficerName: "Auction officer name",
  generalOfficerDesignation: "Auction officer designation",
  incrementAmount: "Increment price",
  incrementExtensionAmount: "Increment price during extension",
  extensionTriggerWindowMinutes: "Extension trigger window (minutes)",
  extensionDurationMinutes: "Extension duration (minutes)",
  contactName: "Inspection contact name",
  contactPhone: "Inspection contact phone",
  branchIfsc: "Branch IFSC",
  reserveAmount: "Reserve price",
  emdAmount: "EMD amount",
  indicativeAmount: "Indicative market value",
  emdStartsAt: "EMD starts",
  emdDeadlineAt: "EMD deadline",
  auctionStartsAt: "Auction starts",
  auctionEndsAt: "Auction ends",
  inspectionAt: "Inspection starts",
  inspectionEndsAt: "Inspection ends",
  sourceAuctionId: "Portal auction ID",
};

const MONEY = new Set<keyof ReviewDraftValues>([
  "incrementAmount",
  "incrementExtensionAmount",
  "reserveAmount",
  "emdAmount",
  "indicativeAmount",
  "pricePerSqFeet",
]);

const IGNORED = new Set<keyof ReviewDraftValues>(["rawFacing"]);

export function draftFieldLabel(field: keyof ReviewDraftValues) {
  return LABELS[field] ?? humanize(field);
}

function humanize(field: string) {
  const words = field.replace(/([A-Z])/g, " $1").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function setAtPath(
  target: Record<string, unknown>,
  path: string,
  value: unknown,
) {
  const keys = path.split(".");
  let node: Record<string, unknown> = target;
  keys.slice(0, -1).forEach((key, index) => {
    if (node[key] == null || typeof node[key] !== "object") {
      node[key] = /^\d+$/.test(keys[index + 1]!) ? [] : {};
    }
    node = node[key] as Record<string, unknown>;
  });
  node[keys[keys.length - 1]!] = value;
}

function sameValue(a: string, b: string) {
  if (a === b) return true;
  const numeric = /^-?\d+(\.\d+)?$/;
  return numeric.test(a) && numeric.test(b) && Number(a) === Number(b);
}

const UNITS: Partial<Record<keyof ReviewDraftValues, keyof ReviewDraftValues>> =
  {
    areaValue: "areaUnit",
    builtUpValue: "builtUpUnit",
    carpetValue: "carpetUnit",
  };

/** DRAFT → Draft, SQ_FT → Sq ft; leaves normal text alone. */
function readableCode(value: string) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(value)) return value;
  const words = value.replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function display(
  field: keyof ReviewDraftValues,
  values: ReviewDraftValues,
): string {
  const value = values[field];
  if (!value) return "";
  if (field === "isLoanAvailable") return value === "true" ? "Yes" : "No";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value))
    return formatDateTime(value);
  const number = Number(value);
  if (/^-?\d+(\.\d+)?$/.test(value) && Number.isFinite(number)) {
    const formatted = number.toLocaleString("en-IN");
    if (MONEY.has(field)) return `₹${formatted}`;
    const unitField = UNITS[field];
    const unit = unitField ? values[unitField] : "";
    return unit
      ? `${formatted} ${readableCode(unit).toLowerCase()}`
      : formatted;
  }
  return readableCode(value);
}

/** Fields the portal changed since the last approved run, for update cases only. */
export function changesFromPreviousRun(
  detail: ReviewCaseDetail,
  kind?: "PROPERTY" | "AUCTION",
): FieldChange[] {
  if (
    detail.reviewCase.caseType === "CREATE" ||
    !detail.existingCatalogue?.property
  ) {
    return [];
  }
  const fields = (detail.union?.fields ?? []) as UnionFieldValue[];
  return changesBetween(
    kind
      ? fields.filter(
          (field) =>
            field.path.startsWith(
              kind === "PROPERTY" ? "property." : "auction.",
            ) ||
            (kind === "PROPERTY" && field.path === "assetClass"),
        )
      : fields,
  );
}

/** Catalogue (before) vs incoming (now) values, one row per form field that differs. */
export function changesBetween(fields: UnionFieldValue[]): FieldChange[] {
  const previousRecord: Record<string, unknown> = {};
  const currentRecord: Record<string, unknown> = {};
  for (const field of fields) {
    if (!field?.path) continue;
    setAtPath(previousRecord, field.path, field.catalogueValue ?? null);
    setAtPath(currentRecord, field.path, field.value ?? null);
  }
  return changesBetweenRecords(previousRecord, currentRecord);
}

/**
 * After a recrawl auto-reverted approval: the portal record that was sent for
 * approval (before) vs the newest crawl of the same listing (now).
 */
export function changesFromRecrawl(
  detail: ReviewCaseDetail,
  kind?: "PROPERTY" | "AUCTION",
): FieldChange[] {
  if (!detail.reviewCase.recrawlReset) return [];
  const queued = (detail.contributions ?? [])
    .filter((item) => item.queueDisposition === "QUEUE" && item.observedAt)
    .sort((a, b) => Date.parse(b.observedAt!) - Date.parse(a.observedAt!));
  const latest = queued[0];
  const previous = queued.find(
    (item) => item !== latest && item.sourceId === latest?.sourceId,
  );
  if (!latest || !previous) return [];
  return changesBetweenRecords(previous.effective, latest.effective, kind);
}

function snapshotData(snapshot: unknown): unknown {
  return snapshot && typeof snapshot === "object" && "data" in snapshot
    ? (snapshot as { data: unknown }).data
    : null;
}

/**
 * One subject, version sent back (before) vs the resubmitted version (now).
 * Empty unless this round is a resubmission with an earlier version on record.
 */
export function changesSinceSentBack(
  detail: ReviewCaseApprovalWorkspace,
  kind: "PROPERTY" | "AUCTION",
): FieldChange[] {
  if (!detail.approval?.resubmission) return [];
  const key = kind === "PROPERTY" ? "property" : "auction";
  const previous = detail.workspace.previousSubjects?.[key];
  const current = detail.workspace.subjects[key];
  if (!previous || !current.snapshotData) return [];
  return changesBetweenRecords(
    { [key]: snapshotData(previous.snapshotData) },
    { [key]: snapshotData(current.snapshotData) },
  );
}

function changesBetweenRecords(
  previousRecord: unknown,
  currentRecord: unknown,
  kind?: "PROPERTY" | "AUCTION",
): FieldChange[] {
  if (kind) {
    const key = kind === "PROPERTY" ? "property" : "auction";
    const scoped = (value: unknown) =>
      value && typeof value === "object"
        ? { [key]: (value as Record<string, unknown>)[key] }
        : {};
    previousRecord = scoped(previousRecord);
    currentRecord = scoped(currentRecord);
  }
  const previous = draftFromRecord(previousRecord);
  const current = draftFromRecord(currentRecord);
  return (Object.keys(current) as Array<keyof ReviewDraftValues>)
    .filter(
      (field) =>
        !IGNORED.has(field) && !sameValue(previous[field], current[field]),
    )
    .map((field) => ({
      field,
      label: LABELS[field] ?? humanize(field),
      previous: display(field, previous),
      current: display(field, current),
    }));
}
