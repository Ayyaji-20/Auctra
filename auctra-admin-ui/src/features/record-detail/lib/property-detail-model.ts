import { reviewCaseSourceMetadata } from "@/features/review/lib/source-metadata";
import type {
  CatalogueLinkedAuction,
  CataloguePropertyDetail,
} from "@/lib/api/types/catalogue";
import type { AuctionStatus, ReviewCaseDetail } from "@/lib/api/types/review";
import { propertyCaseAuctionHref } from "@/features/record-detail/lib/auction-detail-model";
import {
  auctionStatusLabel,
  formatCatalogueDateTime,
  formatReserve,
} from "@/features/catalogue/lib/format";
import { reviewCaseDisplayRef } from "@/features/review/lib/format";

export type PropertyFactsView = {
  sourceUrl: string | null;
  propertyType: string | null;
  subType: string | null;
  areaLabel: string | null;
  builtUpAreaLabel: string | null;
  carpetAreaLabel: string | null;
  pricePerSqFeet: string | null;
  indicativeMarketValue: string | null;
  addressLine: string | null;
  locality: string | null;
  cityState: string;
  district: string | null;
  postalCode: string | null;
  nearestLandmark: string | null;
  bankName: string | null;
  occupancy: string | null;
  titleDeedType: string | null;
  legalAction: string | null;
  symbolicPossessionOn: string | null;
  physicalPossessionOn: string | null;
  coordinates: { latitude: string; longitude: string } | null;
  isLoanAvailable: boolean | null;
  isCorner: boolean | null;
  facing: string | null;
  furnishing: string | null;
  floor: string | null;
  totalFloors: string | null;
  unitsOnFloor: string | null;
  rooms: string | null;
  bathrooms: string | null;
  carParking: string | null;
  projectName: string | null;
  developerName: string | null;
  ageOfConstruction: string | null;
  waterAvailability: string | null;
  electricityStatus: string | null;
  sourceCode: string | null;
  highlights: string | null;
  amenities: string | null;
  description: string | null;
};

export type OwnerFactsView = {
  ownershipType: string | null;
  ownershipOfProperty: string | null;
  ownerName: string | null;
  borrowerName: string | null;
  borrowerAddress: string | null;
  guarantorName: string | null;
  guarantorAddress: string | null;
};

export type AuctionFactsView = {
  sourceUrl: string | null;
  bankBranchLine: string | null;
  bankAddress: string | null;
  branchIfsc: string | null;
  platform: string | null;
  sourceAuctionId: string | null;
  reserveLabel: string | null;
  emdLabel: string | null;
  emdStartsAt: string | null;
  emdDeadlineAt: string | null;
  auctionStartsAt: string | null;
  auctionEndsAt: string | null;
  inspectionAt: string | null;
  inspectionEndsAt: string | null;
  statusLabel: string | null;
  legalAction: string | null;
  officerDesignation: string | null;
  incrementLabel: string | null;
  incrementExtensionLabel: string | null;
  extensionTriggerWindowMinutes: number | null;
  extensionDurationMinutes: number | null;
  officerName: string | null;
  officerPhone: string | null;
};

export type AuctionTableRow = {
  key: string;
  href: string;
  reference: string;
  startsAt: string | null;
  reserveLabel: string;
  emdLabel: string;
  platform: string | null;
  statusLabel: string | null;
};

function areaLabel(
  value: string | number | null | undefined,
  unit: string | null | undefined,
) {
  if (value == null || value === "") {
    return null;
  }
  return `${value}${unit ? ` ${unit}` : ""}`;
}

function pricePerSqFeetLabel(value: unknown): string | null {
  if (value == null || value === "") {
    return null;
  }
  if (typeof value === "object" && value && "amount" in value) {
    return `₹${(value as { amount: string | number }).amount}`;
  }
  return `₹${value}`;
}

function indicativeLabel(
  value: unknown,
  currency?: string | null,
): string | null {
  if (value == null || value === "") {
    return null;
  }
  if (typeof value === "object" && value && "amount" in value) {
    const money = value as { amount: string; currency?: string };
    return formatReserve(money.amount, money.currency ?? currency);
  }
  return formatReserve(String(value), currency ?? "INR");
}

function amenitiesLabel(value: string[] | string | null | undefined) {
  if (Array.isArray(value)) {
    const joined = value.filter(Boolean).join(", ");
    return joined || null;
  }
  return value || null;
}

export function propertyFactsFromReviewCase(
  detail: ReviewCaseDetail,
): PropertyFactsView {
  const source = reviewCaseSourceMetadata(detail);
  const property = detail.mergedDraft?.property;
  const auction = detail.mergedDraft?.auction;
  const address = property?.address;
  return {
    sourceUrl: source.sourceUrl ?? null,
    propertyType: property?.propertyType ?? null,
    subType: property?.subType ?? null,
    areaLabel: areaLabel(property?.area?.value, property?.area?.unit),
    builtUpAreaLabel: areaLabel(
      property?.builtUpArea?.value,
      property?.builtUpArea?.unit,
    ),
    carpetAreaLabel: areaLabel(
      property?.carpetArea?.value,
      property?.carpetArea?.unit,
    ),
    pricePerSqFeet: pricePerSqFeetLabel(property?.pricePerSqFeet),
    indicativeMarketValue: indicativeLabel(auction?.indicativeMarketValue),
    addressLine: address?.line1 ?? null,
    locality: address?.locality ?? null,
    cityState: `${address?.city ?? "—"}${address?.state ? `, ${address.state}` : ""}`,
    district: address?.district ?? null,
    postalCode: address?.postalCode ?? null,
    nearestLandmark: property?.nearestLandmark ?? null,
    bankName: auction?.bankName ?? null,
    occupancy: property?.possessionStatus ?? null,
    titleDeedType: property?.titleDeedType ?? null,
    legalAction: auction?.legalAction ?? null,
    symbolicPossessionOn: property?.symbolicPossessionOn ?? null,
    physicalPossessionOn: property?.physicalPossessionOn ?? null,
    coordinates:
      property?.latitude?.trim() && property?.longitude?.trim()
        ? {
            latitude: property.latitude.trim(),
            longitude: property.longitude.trim(),
          }
        : null,
    isLoanAvailable: property?.isLoanAvailable ?? null,
    isCorner: property?.isCorner ?? null,
    facing: property?.facing ?? null,
    furnishing: property?.furnishing ?? null,
    floor: property?.floor ?? null,
    totalFloors: property?.totalFloors ?? null,
    unitsOnFloor:
      property?.unitsOnFloor != null ? String(property.unitsOnFloor) : null,
    rooms: property?.rooms != null ? String(property.rooms) : null,
    bathrooms: property?.bathrooms != null ? String(property.bathrooms) : null,
    carParking:
      property?.carParking != null ? String(property.carParking) : null,
    projectName: property?.projectName ?? null,
    developerName: property?.developerName ?? null,
    ageOfConstruction: property?.ageOfConstruction
      ? `${property.ageOfConstruction} yrs`
      : null,
    waterAvailability: property?.waterAvailability ?? null,
    electricityStatus: property?.electricityStatus ?? null,
    sourceCode: source.sourceCode || null,
    highlights: property?.highlights ?? null,
    amenities: amenitiesLabel(property?.amenities),
    description: property?.description ?? null,
  };
}

export function ownerFactsFromReviewCase(
  detail: ReviewCaseDetail,
): OwnerFactsView | null {
  const property = detail.mergedDraft?.property;
  if (!property) {
    return null;
  }
  return {
    ownershipType: property.ownershipType ?? null,
    ownershipOfProperty: property.ownershipOfProperty ?? null,
    ownerName: property.ownerName ?? null,
    borrowerName: property.borrowerName ?? null,
    borrowerAddress: property.borrowerAddress ?? null,
    guarantorName: property.guarantorName ?? null,
    guarantorAddress: property.guarantorAddress ?? null,
  };
}

export function auctionFactsFromReviewCase(
  detail: ReviewCaseDetail,
): AuctionFactsView | null {
  const source = reviewCaseSourceMetadata(detail);
  const auction = detail.mergedDraft?.auction;
  if (!auction) {
    return null;
  }
  return {
    sourceUrl: source.sourceUrl ?? null,
    bankBranchLine:
      [auction.bankName, auction.bankBranch].filter(Boolean).join(", ") || null,
    bankAddress: auction.bankAddress ?? null,
    branchIfsc: auction.branchIfsc ?? null,
    platform: source.sourceCode?.toUpperCase() ?? null,
    sourceAuctionId: auction.sourceAuctionId ?? null,
    reserveLabel: formatReserve(
      auction.reservePrice?.amount,
      auction.reservePrice?.currency,
    ),
    emdLabel: formatReserve(
      auction.emdAmount?.amount,
      auction.emdAmount?.currency,
    ),
    emdStartsAt: auction.emdStartsAt
      ? formatCatalogueDateTime(auction.emdStartsAt)
      : null,
    emdDeadlineAt: auction.emdDeadlineAt
      ? formatCatalogueDateTime(auction.emdDeadlineAt)
      : null,
    auctionStartsAt: formatCatalogueDateTime(auction.auctionStartsAt ?? null),
    auctionEndsAt: auction.auctionEndsAt
      ? formatCatalogueDateTime(auction.auctionEndsAt)
      : null,
    inspectionAt: auction.inspectionAt
      ? formatCatalogueDateTime(auction.inspectionAt)
      : null,
    inspectionEndsAt: auction.inspectionEndsAt
      ? formatCatalogueDateTime(auction.inspectionEndsAt)
      : null,
    statusLabel: auction.status
      ? auctionStatusLabel(auction.status as AuctionStatus)
      : null,
    legalAction: auction.legalAction ?? null,
    officerDesignation:
      [auction.generalOfficerName, auction.generalOfficerDesignation]
        .filter(Boolean)
        .join(" — ") || null,
    incrementLabel: auction.incrementPrice
      ? formatReserve(
          auction.incrementPrice?.amount,
          auction.incrementPrice?.currency,
        )
      : null,
    incrementExtensionLabel: auction.incrementPriceDuringExtension
      ? formatReserve(
          auction.incrementPriceDuringExtension?.amount,
          auction.incrementPriceDuringExtension?.currency,
        )
      : null,
    extensionTriggerWindowMinutes:
      auction.extensionTriggerWindowMinutes ?? null,
    extensionDurationMinutes: auction.extensionDurationMinutes ?? null,
    officerName: auction.contactName ?? auction.authorisedOfficer ?? null,
    officerPhone: auction.contactPhone ?? auction.officerPhone ?? null,
  };
}

export function auctionRowsFromReviewCase(
  detail: ReviewCaseDetail,
): AuctionTableRow[] {
  const source = reviewCaseSourceMetadata(detail);
  const auction = detail.mergedDraft?.auction;
  const hasAuction = Boolean(
    auction?.auctionStartsAt || auction?.reservePrice?.amount,
  );
  if (!hasAuction) {
    return [];
  }
  return [
    {
      key: detail.reviewCase.id,
      href: propertyCaseAuctionHref(detail),
      reference: reviewCaseDisplayRef(detail.reviewCase),
      startsAt: auction?.auctionStartsAt ?? null,
      reserveLabel: formatReserve(
        auction?.reservePrice?.amount,
        auction?.reservePrice?.currency,
      ),
      emdLabel: formatReserve(
        auction?.emdAmount?.amount,
        auction?.emdAmount?.currency,
      ),
      platform: source.sourceCode?.toUpperCase() ?? null,
      statusLabel: auction?.status
        ? auctionStatusLabel(auction.status as AuctionStatus)
        : null,
    },
  ];
}

function presentText(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Catalogue property detail: `details` matches the review case property draft. */
export function propertyFactsFromCatalogue(
  property: CataloguePropertyDetail,
): PropertyFactsView {
  const draft = property.details;
  const auction = property.linkedAuctions[0]?.details;
  const address = draft?.address;
  const area = draft?.area?.value ? draft.area : property.area;
  const latitude =
    presentText(draft?.latitude) ?? property.coordinates?.latitude?.trim();
  const longitude =
    presentText(draft?.longitude) ?? property.coordinates?.longitude?.trim();
  const city = address?.city || property.city;
  const state = address?.state || property.state;

  return {
    sourceUrl: property.source.sourceUrl,
    propertyType: draft?.propertyType || property.propertyType,
    subType: draft?.subType ?? null,
    areaLabel: areaLabel(area?.value, area?.unit),
    builtUpAreaLabel: areaLabel(
      draft?.builtUpArea?.value,
      draft?.builtUpArea?.unit,
    ),
    carpetAreaLabel: areaLabel(
      draft?.carpetArea?.value,
      draft?.carpetArea?.unit,
    ),
    pricePerSqFeet: pricePerSqFeetLabel(
      draft?.pricePerSqFeet ?? property.pricePerSqFeet,
    ),
    indicativeMarketValue: indicativeLabel(auction?.indicativeMarketValue),
    addressLine: address?.line1 || property.addressLine,
    locality: address?.locality ?? null,
    cityState: `${city ?? "—"}${state ? `, ${state}` : ""}`,
    district: address?.district ?? null,
    postalCode: address?.postalCode ?? null,
    nearestLandmark: draft?.nearestLandmark ?? null,
    bankName: presentText(auction?.bankName) || property.bankName,
    occupancy: draft?.possessionStatus || property.occupancy,
    titleDeedType: draft?.titleDeedType ?? null,
    legalAction: auction?.legalAction ?? null,
    symbolicPossessionOn: draft?.symbolicPossessionOn ?? null,
    physicalPossessionOn: draft?.physicalPossessionOn ?? null,
    coordinates: latitude && longitude ? { latitude, longitude } : null,
    isLoanAvailable: draft?.isLoanAvailable ?? null,
    isCorner: draft?.isCorner ?? null,
    facing: draft?.facing ?? null,
    furnishing: draft?.furnishing ?? null,
    floor: draft?.floor ?? null,
    totalFloors: draft?.totalFloors ?? null,
    unitsOnFloor:
      draft?.unitsOnFloor != null ? String(draft.unitsOnFloor) : null,
    rooms: draft?.rooms != null ? String(draft.rooms) : null,
    bathrooms: draft?.bathrooms != null ? String(draft.bathrooms) : null,
    carParking: draft?.carParking != null ? String(draft.carParking) : null,
    projectName: draft?.projectName ?? null,
    developerName: draft?.developerName ?? null,
    ageOfConstruction: draft?.ageOfConstruction
      ? `${draft.ageOfConstruction} yrs`
      : null,
    waterAvailability: draft?.waterAvailability ?? null,
    electricityStatus: draft?.electricityStatus ?? null,
    sourceCode: property.source.sourceCode || null,
    highlights: draft?.highlights ?? null,
    amenities: amenitiesLabel(draft?.amenities),
    description: draft?.description ?? null,
  };
}

export function ownerFactsFromCatalogue(
  property: CataloguePropertyDetail,
): OwnerFactsView {
  const draft = property.details;
  return {
    ownershipType: draft?.ownershipType ?? property.ownershipType,
    ownershipOfProperty:
      draft?.ownershipOfProperty ?? property.ownershipOfProperty ?? null,
    ownerName: draft?.ownerName ?? property.ownerName ?? null,
    borrowerName: draft?.borrowerName ?? property.borrowerName ?? null,
    borrowerAddress: draft?.borrowerAddress ?? property.borrowerAddress ?? null,
    guarantorName: draft?.guarantorName ?? property.guarantorName ?? null,
    guarantorAddress:
      draft?.guarantorAddress ?? property.guarantorAddress ?? null,
  };
}

export function auctionFactsFromLinkedAuction(
  auction: CatalogueLinkedAuction,
  sourceUrl: string | null,
  sourceCode?: string | null,
): AuctionFactsView {
  const details = auction.details;
  return {
    sourceUrl,
    bankBranchLine:
      [presentText(details?.bankName), presentText(details?.bankBranch)]
        .filter(Boolean)
        .join(", ") || null,
    bankAddress: details?.bankAddress ?? null,
    branchIfsc: details?.branchIfsc ?? null,
    platform:
      auction.platform?.toUpperCase() ?? sourceCode?.toUpperCase() ?? null,
    sourceAuctionId: details?.sourceAuctionId ?? null,
    reserveLabel: formatReserve(
      details?.reservePrice?.amount ?? auction.reserveAmount,
      details?.reservePrice?.currency ?? auction.currency,
    ),
    emdLabel: formatReserve(
      details?.emdAmount?.amount ?? auction.emdAmount,
      details?.emdAmount?.currency ?? auction.currency,
    ),
    emdStartsAt: details?.emdStartsAt
      ? formatCatalogueDateTime(details.emdStartsAt)
      : null,
    emdDeadlineAt: details?.emdDeadlineAt
      ? formatCatalogueDateTime(details.emdDeadlineAt)
      : null,
    auctionStartsAt: formatCatalogueDateTime(
      presentText(details?.auctionStartsAt) ?? auction.startsAt,
    ),
    auctionEndsAt: details?.auctionEndsAt
      ? formatCatalogueDateTime(details.auctionEndsAt)
      : null,
    inspectionAt: details?.inspectionAt
      ? formatCatalogueDateTime(details.inspectionAt)
      : null,
    inspectionEndsAt: details?.inspectionEndsAt
      ? formatCatalogueDateTime(details.inspectionEndsAt)
      : null,
    statusLabel:
      (details?.status ?? auction.status)
        ? auctionStatusLabel(
            (details?.status ?? auction.status) as AuctionStatus,
          )
        : null,
    legalAction: details?.legalAction ?? null,
    officerDesignation:
      [details?.generalOfficerName, details?.generalOfficerDesignation]
        .filter(Boolean)
        .join(" — ") || null,
    incrementLabel: details?.incrementPrice
      ? formatReserve(
          details?.incrementPrice?.amount,
          details?.incrementPrice?.currency,
        )
      : null,
    incrementExtensionLabel: details?.incrementPriceDuringExtension
      ? formatReserve(
          details?.incrementPriceDuringExtension?.amount,
          details?.incrementPriceDuringExtension?.currency,
        )
      : null,
    extensionTriggerWindowMinutes:
      details?.extensionTriggerWindowMinutes ?? null,
    extensionDurationMinutes: details?.extensionDurationMinutes ?? null,
    officerName: details?.contactName ?? details?.authorisedOfficer ?? null,
    officerPhone: details?.contactPhone ?? details?.officerPhone ?? null,
  };
}

export function auctionRowsFromCatalogue(
  auctions: CatalogueLinkedAuction[],
): AuctionTableRow[] {
  return auctions.map((auction) => ({
    key: auction.auctionId,
    href: `/admin/auctions/${auction.publicId}`,
    reference: auction.reference,
    startsAt: auction.startsAt,
    reserveLabel: formatReserve(
      "reserveAmount" in auction ? auction.reserveAmount : null,
      auction.currency,
    ),
    emdLabel: formatReserve(
      "emdAmount" in auction ? auction.emdAmount : null,
      auction.currency,
    ),
    platform: auction.platform?.toUpperCase() ?? null,
    statusLabel: auction.status ? auctionStatusLabel(auction.status) : null,
  }));
}

export function ownerHasData(owner: OwnerFactsView) {
  return Boolean(
    owner.ownershipType ||
    owner.ownershipOfProperty ||
    owner.ownerName ||
    owner.borrowerName ||
    owner.borrowerAddress,
  );
}
