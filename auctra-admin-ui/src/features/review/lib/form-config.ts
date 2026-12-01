import type { ReviewDraftValues } from "@/features/review/lib/draft";

export const LAND_SUBTYPES = new Set([
  "plot",
  "commercial plot",
  "industrial plot",
  "farm land",
  "plantation",
  "orchard",
]);

export function normalizeSubtype(subType: string | null | undefined): string {
  if (!subType) return "";
  const normalized = subType.trim().toLowerCase().replace(/[_-]+/g, " ");
  if (normalized === "residential plot") return "plot";
  return normalized;
}

export const LAND_DWELLING_FIELDS = new Set<keyof ReviewDraftValues>([
  "rooms",
  "bathrooms",
  "floor",
  "totalFloors",
  "unitsOnFloor",
  "furnishing",
  "projectName",
  "developerName",
]);

/** Extra fields hidden only when subtype is land (e.g. OTHER + Plot). */
export const LAND_SUBTYPE_EXTRA_FIELDS = new Set<keyof ReviewDraftValues>([
  "carParking",
  "ageOfConstruction",
]);

export const HIDDEN_FIELDS_BY_TYPE: Record<
  string,
  ReadonlySet<keyof ReviewDraftValues>
> = {
  AGRICULTURAL: new Set(LAND_DWELLING_FIELDS),
  INDUSTRIAL: new Set(["rooms", "bathrooms", "furnishing"]),
};

function isLandSubtype(subType: string | null | undefined): boolean {
  if (!subType) return false;
  const normalized = normalizeSubtype(subType);
  if (!normalized) return false;
  return (
    LAND_SUBTYPES.has(normalized) ||
    normalized === "plot" ||
    normalized.endsWith(" plot") ||
    normalized === "farm land" ||
    normalized === "plantation" ||
    normalized === "orchard"
  );
}

export function isReviewFieldVisible(
  propertyType: string,
  subType: string | null | undefined,
  name: keyof ReviewDraftValues,
): boolean {
  if (HIDDEN_FIELDS_BY_TYPE[propertyType]?.has(name)) {
    return false;
  }
  if (!isLandSubtype(subType)) {
    return true;
  }
  return (
    !LAND_DWELLING_FIELDS.has(name) && !LAND_SUBTYPE_EXTRA_FIELDS.has(name)
  );
}

/** Last-resort for tests when reference-data is unavailable. Prefer API `possessionStatuses`. */
export const POSSESSION_STATUSES = ["Physical", "Symbolic"] as const;

/** Last-resort for tests when reference-data is unavailable. Prefer API `ownershipTypes`. */
export const OWNERSHIP_TYPES = [
  "Freehold",
  "Leasehold",
  "Cooperative",
  "Power of Attorney",
] as const;

export const COUNTRY_OPTIONS = [{ value: "IN", label: "India" }] as const;

export const CURRENCIES = ["INR"] as const;

/** Last-resort labels for tests when reference-data is unavailable. Prefer API `states`. */
export const INDIAN_STATES = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
] as const;
