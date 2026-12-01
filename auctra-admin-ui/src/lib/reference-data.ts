/** Client-safe reference data types and offline fallback (tests only). */

export type ReferenceOption = {
  code: string;
  label: string;
};

export type OperationsReferenceData = {
  assetClasses: ReferenceOption[];
  propertyTypes: ReferenceOption[];
  propertySubTypesByType: Record<string, ReferenceOption[]>;
  auctionStatuses: ReferenceOption[];
  areaUnits: ReferenceOption[];
  caseTypes: ReferenceOption[];
  decisionReasonCodes: ReferenceOption[];
  unpublishReasonCodes: ReferenceOption[];
  websiteStates: ReferenceOption[];
  states: ReferenceOption[];
  possessionStatuses: ReferenceOption[];
  ownershipTypes: ReferenceOption[];
};

/** Reject-relevant subset of decisionReasonCodes (M5). */
const REJECT_REASON_CODES = new Set([
  "DUPLICATE_REJECTED",
  "INVALID_DATA",
  "OTHER",
]);

/** Filters decision reason codes to those shown in the reject dialog. */
export function rejectReasonOptions(
  data: OperationsReferenceData,
): ReferenceOption[] {
  return data.decisionReasonCodes.filter((option) =>
    REJECT_REASON_CODES.has(option.code),
  );
}

/** Offline fallback for unit tests only — production must fail closed. */
export const FALLBACK_OPERATIONS_REFERENCE_DATA: OperationsReferenceData = {
  assetClasses: [
    { code: "PROPERTY", label: "Property" },
    { code: "VEHICLE", label: "Vehicle" },
    { code: "MACHINERY", label: "Machinery" },
  ],
  propertyTypes: [
    { code: "RESIDENTIAL", label: "Residential" },
    { code: "COMMERCIAL", label: "Commercial" },
    { code: "INDUSTRIAL", label: "Industrial" },
    { code: "AGRICULTURAL", label: "Agricultural" },
    { code: "OTHER", label: "Other" },
  ],
  propertySubTypesByType: {},
  auctionStatuses: [
    { code: "SCHEDULED", label: "Scheduled" },
    { code: "OPEN", label: "Open" },
    { code: "CLOSED", label: "Closed" },
    { code: "CANCELLED", label: "Cancelled" },
  ],
  areaUnits: [
    { code: "SQ_FT", label: "Sq. ft." },
    { code: "SQ_M", label: "Sq. m" },
    { code: "SQ_YARD", label: "Sq. yard" },
    { code: "ACRE", label: "Acre" },
    { code: "HECTARE", label: "Hectare" },
  ],
  caseTypes: [
    { code: "CREATE", label: "Create" },
    { code: "UPDATE", label: "Update" },
    { code: "REACTIVATION", label: "Reactivation" },
    { code: "CROSS_SOURCE_ENRICHMENT", label: "Cross-source enrichment" },
  ],
  decisionReasonCodes: [
    { code: "DATA_REVIEWED", label: "Data reviewed" },
    { code: "DUPLICATE_REJECTED", label: "Duplicate rejected" },
    { code: "INVALID_DATA", label: "Invalid data" },
    { code: "OPERATOR_DECISION", label: "Operator decision" },
    { code: "OTHER", label: "Other" },
  ],
  unpublishReasonCodes: [
    { code: "OPERATOR_DECISION", label: "Operator decision" },
    { code: "WITHDRAWN", label: "Withdrawn" },
    { code: "DATA_ISSUE", label: "Data issue" },
    { code: "OTHER", label: "Other" },
  ],
  websiteStates: [
    { code: "NOT_PUBLISHED", label: "Not published" },
    { code: "PUBLISHED", label: "Published" },
    { code: "REMOVED", label: "Unpublished" },
  ],
  states: [
    { code: "AP", label: "Andhra Pradesh" },
    { code: "AR", label: "Arunachal Pradesh" },
    { code: "AS", label: "Assam" },
    { code: "BR", label: "Bihar" },
    { code: "CG", label: "Chhattisgarh" },
    { code: "GA", label: "Goa" },
    { code: "GJ", label: "Gujarat" },
    { code: "HR", label: "Haryana" },
    { code: "HP", label: "Himachal Pradesh" },
    { code: "JH", label: "Jharkhand" },
    { code: "KA", label: "Karnataka" },
    { code: "KL", label: "Kerala" },
    { code: "MP", label: "Madhya Pradesh" },
    { code: "MH", label: "Maharashtra" },
    { code: "MN", label: "Manipur" },
    { code: "ML", label: "Meghalaya" },
    { code: "MZ", label: "Mizoram" },
    { code: "NL", label: "Nagaland" },
    { code: "OD", label: "Odisha" },
    { code: "PB", label: "Punjab" },
    { code: "RJ", label: "Rajasthan" },
    { code: "SK", label: "Sikkim" },
    { code: "TN", label: "Tamil Nadu" },
    { code: "TS", label: "Telangana" },
    { code: "TR", label: "Tripura" },
    { code: "UP", label: "Uttar Pradesh" },
    { code: "UK", label: "Uttarakhand" },
    { code: "WB", label: "West Bengal" },
    { code: "AN", label: "Andaman and Nicobar Islands" },
    { code: "CH", label: "Chandigarh" },
    { code: "DH", label: "Dadra and Nagar Haveli and Daman and Diu" },
    { code: "DL", label: "Delhi" },
    { code: "JK", label: "Jammu and Kashmir" },
    { code: "LA", label: "Ladakh" },
    { code: "LD", label: "Lakshadweep" },
    { code: "PY", label: "Puducherry" },
  ],
  possessionStatuses: [
    { code: "Physical", label: "Physical" },
    { code: "Symbolic", label: "Symbolic" },
  ],
  ownershipTypes: [
    { code: "Freehold", label: "Freehold" },
    { code: "Leasehold", label: "Leasehold" },
    { code: "Cooperative", label: "Cooperative" },
    { code: "Power of Attorney", label: "Power of Attorney" },
  ],
};
