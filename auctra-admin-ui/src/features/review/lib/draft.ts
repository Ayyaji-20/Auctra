import type {
  ReviewCaseDetail,
  ReviewContribution,
} from "@/lib/api/types/review";
import { normalizePropertyFacing } from "@/features/review/lib/property-facing";

/** Fields collectMaterializationIssues requires before a case can be approved. */
export const MATERIALIZATION_REQUIRED = {
  propertyType: true,
  addressLine1: true,
  city: true,
  state: true,
  reservePrice: true,
  auctionStatus: true,
  auctionStartsAt: true,
} as const;

const APPROVABLE_AUCTION_STATUSES = new Set(["SCHEDULED", "OPEN", "CLOSED"]);

const REQUIRED_DRAFT_FIELDS: Array<{
  name: keyof ReviewDraftValues;
  message: string;
  filled?: (value: string) => boolean;
}> = [
  { name: "propertyType", message: "Property type is required" },
  { name: "line1", message: "Address is required" },
  { name: "city", message: "City is required" },
  { name: "state", message: "State is required" },
  { name: "reserveAmount", message: "Reserve price is required" },
  {
    name: "auctionStatus",
    message: "Auction status must be SCHEDULED, OPEN, or CLOSED",
    filled: (value) => APPROVABLE_AUCTION_STATUSES.has(value),
  },
  { name: "auctionStartsAt", message: "Auction start time is required" },
];

/** Required fields that are still empty on the current draft. */
export function missingRequiredFields(values: ReviewDraftValues) {
  const missing: Partial<Record<keyof ReviewDraftValues, string>> = {};
  for (const field of REQUIRED_DRAFT_FIELDS) {
    const value = values[field.name].trim();
    const filled = field.filled ? field.filled(value) : value.length > 0;
    if (!filled) {
      missing[field.name] = field.message;
    }
  }
  return { ...missing, ...enrichmentFieldErrors(values) };
}

function enrichmentFieldErrors(values: ReviewDraftValues) {
  const missing: Partial<Record<keyof ReviewDraftValues, string>> = {};
  for (const name of ["extensionTriggerWindowMinutes", "extensionDurationMinutes"] as const) {
    const value = values[name].trim();
    if (value && (!/^\d+$/.test(value) || Number(value) > 2147483647)) {
      missing[name] = "Enter a whole number of minutes, zero or greater";
    }
  }
  for (const name of ["incrementAmount", "incrementExtensionAmount"] as const) {
    const value = values[name].trim();
    if (value && !/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(value)) {
      missing[name] = "Enter a non-negative amount with up to two decimal places";
    }
  }
  return missing;
}

export type ReviewDraftValues = {
  isLoanAvailable: string;
  generalOfficerName: string;
  generalOfficerDesignation: string;
  incrementAmount: string;
  incrementExtensionAmount: string;
  extensionTriggerWindowMinutes: string;
  extensionDurationMinutes: string;

  assetClass: string;
  propertyType: string;
  subType: string;
  title: string;
  description: string;
  possessionStatus: string;
  ownershipType: string;
  ownershipOfProperty: string;
  titleDeedType: string;
  line1: string;
  locality: string;
  district: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  areaValue: string;
  areaUnit: string;
  builtUpValue: string;
  builtUpUnit: string;
  carpetValue: string;
  carpetUnit: string;
  pricePerSqFeet: string;
  latitude: string;
  longitude: string;
  nearestLandmark: string;
  isCorner: string;
  facing: string;
  rawFacing: string;
  furnishing: string;
  floor: string;
  totalFloors: string;
  unitsOnFloor: string;
  rooms: string;
  bathrooms: string;
  carParking: string;
  amenities: string;
  projectName: string;
  developerName: string;
  ageOfConstruction: string;
  waterAvailability: string;
  electricityStatus: string;
  highlights: string;
  symbolicPossessionOn: string;
  physicalPossessionOn: string;
  bankName: string;
  bankBranch: string;
  bankAddress: string;
  branchIfsc: string;
  reserveAmount: string;
  reserveCurrency: string;
  emdAmount: string;
  emdCurrency: string;
  indicativeAmount: string;
  indicativeCurrency: string;
  emdStartsAt: string;
  emdDeadlineAt: string;
  auctionStartsAt: string;
  auctionEndsAt: string;
  inspectionAt: string;
  inspectionEndsAt: string;
  auctionStatus: string;
  legalAction: string;
  sourceAuctionId: string;
  contactName: string;
  contactPhone: string;
  ownerName: string;
  borrowerName: string;
  borrowerAddress: string;
  guarantorName: string;
  guarantorAddress: string;
};

export const EMPTY_DRAFT: ReviewDraftValues = {
  isLoanAvailable: "",
  generalOfficerName: "",
  generalOfficerDesignation: "",
  incrementAmount: "",
  incrementExtensionAmount: "",
  extensionTriggerWindowMinutes: "",
  extensionDurationMinutes: "",

  assetClass: "",
  propertyType: "",
  subType: "",
  title: "",
  description: "",
  possessionStatus: "",
  ownershipType: "",
  ownershipOfProperty: "",
  titleDeedType: "",
  line1: "",
  locality: "",
  district: "",
  city: "",
  state: "",
  postalCode: "",
  country: "",
  areaValue: "",
  areaUnit: "",
  builtUpValue: "",
  builtUpUnit: "",
  carpetValue: "",
  carpetUnit: "",
  pricePerSqFeet: "",
  latitude: "",
  longitude: "",
  nearestLandmark: "",
  isCorner: "",
  facing: "",
  rawFacing: "",
  furnishing: "",
  floor: "",
  totalFloors: "",
  unitsOnFloor: "",
  rooms: "",
  bathrooms: "",
  carParking: "",
  amenities: "",
  projectName: "",
  developerName: "",
  ageOfConstruction: "",
  waterAvailability: "",
  electricityStatus: "",
  highlights: "",
  symbolicPossessionOn: "",
  physicalPossessionOn: "",
  bankName: "",
  bankBranch: "",
  bankAddress: "",
  branchIfsc: "",
  reserveAmount: "",
  reserveCurrency: "",
  emdAmount: "",
  emdCurrency: "",
  indicativeAmount: "",
  indicativeCurrency: "",
  emdStartsAt: "",
  emdDeadlineAt: "",
  auctionStartsAt: "",
  auctionEndsAt: "",
  inspectionAt: "",
  inspectionEndsAt: "",
  auctionStatus: "",
  legalAction: "",
  sourceAuctionId: "",
  contactName: "",
  contactPhone: "",
  ownerName: "",
  borrowerName: "",
  borrowerAddress: "",
  guarantorName: "",
  guarantorAddress: "",
};

function text(value: string | number | null | undefined) {
  if (value == null) {
    return "";
  }
  return String(value);
}

/** datetime-local value from an ISO timestamp. */
export function toDateTimeLocal(value: string | null | undefined) {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** ISO-8601 UTC timestamp from a datetime-local value. */
export function fromDateTimeLocal(value: string) {
  if (!value.trim()) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

/** Queued contribution is the candidate a data-entry save patches. */
export function primaryContribution(
  contributions: ReviewContribution[] | undefined,
) {
  if (!contributions?.length) {
    return null;
  }
  const queued = contributions.filter((item) => item.queueDisposition === "QUEUE");
  const pool = queued.length ? queued : contributions;
  return pool.reduce((best, item) => {
    const time = Date.parse(item.observedAt ?? "");
    const previous = Date.parse(best.observedAt ?? "");
    return Number.isFinite(time) && (!Number.isFinite(previous) || time > previous || time === previous && item.candidateId > best.candidateId) ? item : best;
  });
}

/** Flattens mergedDraft into editable strings. */
export function draftFromDetail(detail: ReviewCaseDetail): ReviewDraftValues {
  return draftFromRecord(detail.mergedDraft);
}

export function draftFromRecord(record: any): ReviewDraftValues {
  const property = record?.property;
  const auction = record?.auction;
  const address = property?.address;
  return {
    ...EMPTY_DRAFT,
    assetClass: text(record?.assetClass),
    propertyType: text(property?.propertyType),
    subType: text(property?.subType),
    title: text(property?.title),
    description: text(property?.description),
    possessionStatus: text(property?.possessionStatus),
    ownershipType: text(property?.ownershipType),
    ownershipOfProperty: text(property?.ownershipOfProperty),
    titleDeedType: text(property?.titleDeedType),
    line1: text(address?.line1),
    locality: text(address?.locality),
    district: text(address?.district),
    city: text(address?.city),
    state: text(address?.state),
    postalCode: text(address?.postalCode),
    country: text(address?.country),
    areaValue: text(property?.area?.value),
    areaUnit: text(property?.area?.unit),
    builtUpValue: text(property?.builtUpArea?.value),
    builtUpUnit: text(property?.builtUpArea?.unit),
    carpetValue: text(property?.carpetArea?.value),
    carpetUnit: text(property?.carpetArea?.unit),
    pricePerSqFeet: text(
      typeof property?.pricePerSqFeet === "object" && property?.pricePerSqFeet
        ? property.pricePerSqFeet.amount
        : property?.pricePerSqFeet
    ),
    latitude: text(property?.latitude),
    longitude: text(property?.longitude),
    nearestLandmark: text(property?.nearestLandmark),
    isLoanAvailable: property?.isLoanAvailable == null ? "" : String(property.isLoanAvailable),
    isCorner:
      property?.isCorner == null ? "" : property.isCorner ? "true" : "false",
    facing: normalizePropertyFacing(text(property?.facing)),
    rawFacing: text(property?.facing),
    furnishing: text(property?.furnishing),
    floor: text(property?.floor),
    totalFloors: text(property?.totalFloors),
    unitsOnFloor: text(property?.unitsOnFloor),
    rooms: text(property?.rooms),
    bathrooms: text(property?.bathrooms),
    carParking: text(property?.carParking),
    amenities: (property?.amenities ?? []).join(", "),
    projectName: text(property?.projectName),
    developerName: text(property?.developerName),
    ageOfConstruction: text(property?.ageOfConstruction),
    waterAvailability: text(property?.waterAvailability),
    electricityStatus: text(property?.electricityStatus),
    highlights: text(property?.highlights),
    symbolicPossessionOn: text(property?.symbolicPossessionOn),
    physicalPossessionOn: text(property?.physicalPossessionOn),
    ownerName: text(property?.ownerName),
    borrowerName: text(property?.borrowerName),
    borrowerAddress: text(property?.borrowerAddress),
    guarantorName: text(property?.guarantorName),
    guarantorAddress: text(property?.guarantorAddress),
    bankName: text(auction?.bankName),
    bankBranch: text(auction?.bankBranch),
    bankAddress: text(auction?.bankAddress),
    branchIfsc: text(auction?.branchIfsc),
    reserveAmount: text(auction?.reservePrice?.amount),
    reserveCurrency: text(auction?.reservePrice?.currency) || "INR",
    emdAmount: text(auction?.emdAmount?.amount),
    emdCurrency: text(auction?.emdAmount?.currency) || "INR",
    indicativeAmount: text(
      typeof auction?.indicativeMarketValue === "object" && auction?.indicativeMarketValue
        ? auction.indicativeMarketValue.amount
        : auction?.indicativeMarketValue
    ),
    indicativeCurrency: text(
      typeof auction?.indicativeMarketValue === "object" && auction?.indicativeMarketValue
        ? auction.indicativeMarketValue.currency
        : "INR"
    ) || "INR",
    emdStartsAt: toDateTimeLocal(auction?.emdStartsAt),
    emdDeadlineAt: toDateTimeLocal(auction?.emdDeadlineAt),
    auctionStartsAt: toDateTimeLocal(auction?.auctionStartsAt),
    auctionEndsAt: toDateTimeLocal(auction?.auctionEndsAt),
    inspectionAt: toDateTimeLocal(auction?.inspectionAt),
    inspectionEndsAt: toDateTimeLocal(auction?.inspectionEndsAt),
    auctionStatus: text(auction?.status),
    legalAction: text(auction?.legalAction),
    sourceAuctionId: text(auction?.sourceAuctionId),
    generalOfficerName: text(auction?.generalOfficerName),
    generalOfficerDesignation: text(auction?.generalOfficerDesignation),
    incrementAmount: text(auction?.incrementPrice?.amount),
    incrementExtensionAmount: text(auction?.incrementPriceDuringExtension?.amount),
    extensionTriggerWindowMinutes: text(auction?.extensionTriggerWindowMinutes),
    extensionDurationMinutes: text(auction?.extensionDurationMinutes),
    contactName: text(auction?.contactName ?? auction?.authorisedOfficer),
    contactPhone: text(auction?.contactPhone ?? auction?.officerPhone),
  };
}

function trimmed(value: string) {
  const next = value.trim();
  return next ? next : null;
}

function calendarDatePatch(value: string) {
  const next = trimmed(value);
  if (!next) {
    return null;
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(next) ? next : undefined;
}

function optionalInt(value: string) {
  const next = trimmed(value);
  if (!next) {
    return null;
  }
  const parsed = Number(next);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return undefined;
  }
  return parsed;
}

function areaPatch(value: string, unit: string) {
  const amount = trimmed(value);
  if (!amount) {
    return null;
  }
  return { value: amount, unit: trimmed(unit) ?? "SQ_FT" };
}

function moneyPatch(amount: string, currency: string) {
  const next = trimmed(amount);
  if (!next) {
    return null;
  }
  return { amount: next, currency: trimmed(currency) ?? "INR" };
}

function agePatch(value: string) {
  const next = trimmed(value);
  if (!next) {
    return null;
  }
  if (/^\d+$/.test(next)) {
    return Number(next);
  }
  return next;
}

/** PATCH /candidates/:id corrections. Null clears an optional field. */
export function correctionsFromDraft(
  values: ReviewDraftValues,
  original: ReviewDraftValues,
) {
  const errors = Object.values(enrichmentFieldErrors(values));
  if (errors.length > 0) throw new Error(errors[0]);
  const amenities = values.amenities
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  const country = trimmed(values.country);
  const propertyType = trimmed(values.propertyType);
  const auctionStartsAt = fromDateTimeLocal(values.auctionStartsAt);
  const bankName = trimmed(values.bankName);
  const auctionStatus = trimmed(values.auctionStatus);
  const reservePrice = moneyPatch(values.reserveAmount, values.reserveCurrency);

  function diff(
    key: keyof ReviewDraftValues,
    patchValue: any,
    isComplex = false,
  ) {
    if (values[key] === original[key] && !isComplex) {
      return undefined; // unchanged
    }
    return patchValue;
  }

  // Helper for complex patches (areas, money)
  function diffComplex(
    keys: Array<keyof ReviewDraftValues>,
    patchValue: any,
  ) {
    const changed = keys.some((k) => values[k] !== original[k]);
    return changed ? patchValue : undefined;
  }

  const propertyPatch = {
    ...(propertyType && values.propertyType !== original.propertyType
      ? { propertyType }
      : {}),
    subType: diff("subType", trimmed(values.subType)),
    title: diff("title", trimmed(values.title)),
    description: diff("description", trimmed(values.description)),
    possessionStatus: diff("possessionStatus", trimmed(values.possessionStatus)),
    ownershipType: diff("ownershipType", trimmed(values.ownershipType)),
    ownershipOfProperty: diff("ownershipOfProperty", trimmed(values.ownershipOfProperty)),
    titleDeedType: diff("titleDeedType", trimmed(values.titleDeedType)),
    address: {
      ...(trimmed(values.line1) ? { line1: trimmed(values.line1) } : {}),
      locality: diff("locality", trimmed(values.locality)),
      district: diff("district", trimmed(values.district)),
      ...(trimmed(values.city) ? { city: trimmed(values.city) } : {}),
      ...(trimmed(values.state) ? { state: trimmed(values.state) } : {}),
      postalCode: diff("postalCode", trimmed(values.postalCode)),
      ...(country && country.length === 2 ? { country } : {}),
    },
    area: diffComplex(["areaValue", "areaUnit"], areaPatch(values.areaValue, values.areaUnit)),
    builtUpArea: diffComplex(["builtUpValue", "builtUpUnit"], areaPatch(values.builtUpValue, values.builtUpUnit)),
    carpetArea: diffComplex(["carpetValue", "carpetUnit"], areaPatch(values.carpetValue, values.carpetUnit)),
    pricePerSqFeet: diff("pricePerSqFeet", trimmed(values.pricePerSqFeet)),
    latitude: diff("latitude", trimmed(values.latitude)),
    longitude: diff("longitude", trimmed(values.longitude)),
    nearestLandmark: diff("nearestLandmark", trimmed(values.nearestLandmark)),
    isLoanAvailable: diff("isLoanAvailable", values.isLoanAvailable === "true" ? true : values.isLoanAvailable === "false" ? false : null),
    isCorner: diff(
      "isCorner",
      values.isCorner === "true"
        ? true
        : values.isCorner === "false"
          ? false
          : null,
    ),
    facing:
      original.rawFacing && values.facing !== original.rawFacing
        ? trimmed(values.facing)
        : diff("facing", trimmed(values.facing)),
    furnishing: diff("furnishing", trimmed(values.furnishing)),
    floor: diff("floor", trimmed(values.floor)),
    totalFloors: diff("totalFloors", trimmed(values.totalFloors)),
    unitsOnFloor: diff("unitsOnFloor", optionalInt(values.unitsOnFloor)),
    rooms: diff("rooms", optionalInt(values.rooms)),
    bathrooms: diff("bathrooms", optionalInt(values.bathrooms)),
    carParking: diff("carParking", optionalInt(values.carParking)),
    amenities: diff("amenities", amenities.length > 0 ? amenities : null, true),
    projectName: diff("projectName", trimmed(values.projectName)),
    developerName: diff("developerName", trimmed(values.developerName)),
    ageOfConstruction: diff("ageOfConstruction", agePatch(values.ageOfConstruction)),
    waterAvailability: diff("waterAvailability", trimmed(values.waterAvailability)),
    electricityStatus: diff("electricityStatus", trimmed(values.electricityStatus)),
    highlights: diff("highlights", trimmed(values.highlights)),
    symbolicPossessionOn: diff("symbolicPossessionOn", calendarDatePatch(values.symbolicPossessionOn)),
    physicalPossessionOn: diff("physicalPossessionOn", calendarDatePatch(values.physicalPossessionOn)),
    ownerName: diff("ownerName", trimmed(values.ownerName)),
    borrowerName: diff("borrowerName", trimmed(values.borrowerName)),
    borrowerAddress: diff("borrowerAddress", trimmed(values.borrowerAddress)),
    guarantorName: diff("guarantorName", trimmed(values.guarantorName)),
    guarantorAddress: diff("guarantorAddress", trimmed(values.guarantorAddress)),
  };

  const auctionPatch = {
    ...(bankName && values.bankName !== original.bankName ? { bankName } : {}),
    bankBranch: diff("bankBranch", trimmed(values.bankBranch)),
    bankAddress: diff("bankAddress", trimmed(values.bankAddress)),
    branchIfsc: diff("branchIfsc", trimmed(values.branchIfsc)),
    ...(reservePrice && (values.reserveAmount !== original.reserveAmount || values.reserveCurrency !== original.reserveCurrency)
      ? { reservePrice }
      : {}),
    emdAmount: diffComplex(["emdAmount", "emdCurrency"], moneyPatch(values.emdAmount, values.emdCurrency)),
    indicativeMarketValue: diffComplex(["indicativeAmount", "indicativeCurrency"], moneyPatch(values.indicativeAmount, values.indicativeCurrency)),
    emdStartsAt: diff("emdStartsAt", fromDateTimeLocal(values.emdStartsAt)),
    emdDeadlineAt: diff("emdDeadlineAt", fromDateTimeLocal(values.emdDeadlineAt)),
    ...(auctionStartsAt && values.auctionStartsAt !== original.auctionStartsAt
      ? { auctionStartsAt }
      : {}),
    auctionEndsAt: diff("auctionEndsAt", fromDateTimeLocal(values.auctionEndsAt)),
    inspectionAt: diff("inspectionAt", fromDateTimeLocal(values.inspectionAt)),
    inspectionEndsAt: diff("inspectionEndsAt", fromDateTimeLocal(values.inspectionEndsAt)),
    ...(auctionStatus && values.auctionStatus !== original.auctionStatus
      ? { status: auctionStatus }
      : {}),
    legalAction: diff("legalAction", trimmed(values.legalAction)),
    sourceAuctionId: diff("sourceAuctionId", trimmed(values.sourceAuctionId)),
    generalOfficerName: diff("generalOfficerName", trimmed(values.generalOfficerName)),
    generalOfficerDesignation: diff("generalOfficerDesignation", trimmed(values.generalOfficerDesignation)),
    incrementPrice: diffComplex(["incrementAmount", "reserveCurrency"], moneyPatch(values.incrementAmount, values.reserveCurrency)),
    incrementPriceDuringExtension: diffComplex(["incrementExtensionAmount", "reserveCurrency"], moneyPatch(values.incrementExtensionAmount, values.reserveCurrency)),
    extensionTriggerWindowMinutes: diff("extensionTriggerWindowMinutes", optionalInt(values.extensionTriggerWindowMinutes)),
    extensionDurationMinutes: diff("extensionDurationMinutes", optionalInt(values.extensionDurationMinutes)),
    contactName: diff("contactName", trimmed(values.contactName)),
    contactPhone: diff("contactPhone", trimmed(values.contactPhone)),
  };

  // Strip undefined keys
  const cleanPropertyPatch = Object.fromEntries(
    Object.entries(propertyPatch).filter(([_, v]) => v !== undefined)
  );
  
  const cleanAuctionPatch = Object.fromEntries(
    Object.entries(auctionPatch).filter(([_, v]) => v !== undefined)
  );

  return {
    ...(trimmed(values.assetClass) && values.assetClass !== original.assetClass
      ? { assetClass: trimmed(values.assetClass) }
      : {}),
    property: cleanPropertyPatch,
    auction: cleanAuctionPatch,
  };
}
