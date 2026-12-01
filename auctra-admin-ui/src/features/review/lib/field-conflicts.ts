import type { ReviewCaseDetail } from "@/lib/api/types/review";
import type { ReviewDraftValues } from "@/features/review/lib/draft";

export type FieldConflictOption = {
  valueText: string;
  sourceLabel: string;
};

export type FieldConflictHint = {
  path: string;
  options: FieldConflictOption[];
};

const PATH_TO_DRAFT_KEY: Record<string, keyof ReviewDraftValues> = {
  "property.isLoanAvailable": "isLoanAvailable",
  "auction.generalOfficerName": "generalOfficerName",
  "auction.generalOfficerDesignation": "generalOfficerDesignation",
  "auction.incrementPrice.amount": "incrementAmount",
  "auction.incrementPriceDuringExtension.amount": "incrementExtensionAmount",
  "auction.extensionTriggerWindowMinutes": "extensionTriggerWindowMinutes",
  "auction.extensionDurationMinutes": "extensionDurationMinutes",
  "property.title": "title",
  "property.description": "description",
  "property.area.value": "areaValue",
  "property.area.unit": "areaUnit",
  "property.propertyType": "propertyType",
  "property.propertySubType": "subType",
  "property.address.line1": "line1",
  "property.address.city": "city",
  "property.address.locality": "locality",
  "property.address.state": "state",
  "property.address.postalCode": "postalCode",
  "auction.reservePrice.amount": "reserveAmount",
  "auction.reservePrice.currency": "reserveCurrency",
  "auction.emdAmount.amount": "emdAmount",
  "auction.bankName": "bankName",
  "auction.branchName": "bankBranch",
  "auction.auctionStartsAt": "auctionStartsAt",
  "auction.auctionEndsAt": "auctionEndsAt",
  "auction.status": "auctionStatus",
  "auction.contactName": "contactName",
  "auction.contactPhone": "contactPhone",
};

function formatOptionValue(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "object") {
    if ("amount" in val) return String(val.amount ?? "");
    return JSON.stringify(val);
  }
  return String(val);
}

function sourceLabel(source: { sourceCode?: string | null }): string {
  if (!source.sourceCode || source.sourceCode === "__catalogue__")
    return "Catalogue";
  return source.sourceCode.toUpperCase();
}

export function extractFieldConflicts(
  conflicts?: ReviewCaseDetail["conflicts"],
): Partial<Record<keyof ReviewDraftValues, FieldConflictHint>> {
  if (!conflicts || !Array.isArray(conflicts)) return {};
  const result: Partial<Record<keyof ReviewDraftValues, FieldConflictHint>> =
    {};

  for (const c of conflicts) {
    const draftKey = PATH_TO_DRAFT_KEY[c.path];
    if (!draftKey) continue;

    const options: FieldConflictOption[] = [];
    for (const opt of c.options) {
      const valStr = formatOptionValue(opt.value);
      if (!valStr) continue;
      const src = opt.sources.map((s) => sourceLabel(s)).join(", ");
      options.push({
        valueText: valStr,
        sourceLabel: src || "Other source",
      });
    }

    if (options.length > 1) {
      result[draftKey] = {
        path: c.path,
        options,
      };
    }
  }

  return result;
}
