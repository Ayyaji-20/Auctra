import type { AuctionStatus, CatalogueApprovalProgress, DocumentSourceReference, ReviewAuctionDraft, ReviewPropertyDraft } from "@/lib/api/types/review";

export type WebsiteState = "NOT_PUBLISHED" | "PUBLISHED" | "REMOVED";

export type PublishingStatus =
  "PUBLISHED" | "READY" | "UNPUBLISHED" | "ARCHIVED";

export type PublishingDesk =
  "all" | "published" | "ready" | "unpublished" | "archived";

export type CatalogueSourceMeta = {
  sourceCode: string | null;
  sourceId: string | null;
  sourceUrl: string | null;
  sourcePropertyId: string | null;
  observedAt: string | null;
};

export type CatalogueArea = {
  value: string | null;
  unit: string | null;
};

export type CatalogueCoordinates = {
  latitude: string | null;
  longitude: string | null;
};

export type CatalogueAssetPreview = {
  checksumSha256?: string;
  sourceReferences?: DocumentSourceReference[] | null;
  fileName: string;
  label: string;
  mimeType?: string;
  byteSize?: string;
  url?: string | null;
  kind?: "image" | "document";
};

export type CatalogueLinkedAuction = {
  auctionId: string;
  publicId: string;
  reference: string;
  startsAt: string | null;
  reserveAmount: string | null;
  emdAmount: string | null;
  indicativeMarketValue?: string | null;
  currency: string | null;
  platform: string | null;
  status: AuctionStatus;
  overallApproval: CatalogueApprovalProgress;
  /** Same shape as a review case auction. Prefer this over a separate auction GET. */
  details?: ReviewAuctionDraft | null;
};

export type CataloguePropertyListItem = {
  propertyId: string;
  publicId: string;
  reference: string;
  title: string;
  addressLine: string;
  city: string;
  state: string | null;
  propertyType: string;
  bankName: string | null;
  linkedAuctionCount: number;
  nextAuctionStartsAt: string | null;
  websiteState: WebsiteState;
  publishingStatus?: PublishingStatus | null;
  /** An approved update is waiting for a publisher. */
  updateReady?: boolean;
  overallApproval: CatalogueApprovalProgress;
  updatedAt: string;
  version: number;
};

export type PublicationReviewCase = { id: string; version: number };

export type CataloguePropertyDetail = CataloguePropertyListItem & {
  publicationReviewCase?: PublicationReviewCase | null;
  publicationAuction?: {
    auctionId: string | null;
    reference: string;
    startsAt: string | null;
  } | null;
  occupancy: string | null;
  ownershipType: string | null;
  ownershipOfProperty?: string | null;
  pricePerSqFeet?: string | null;
  ownerName?: string | null;
  borrowerName?: string | null;
  borrowerAddress?: string | null;
  guarantorName?: string | null;
  guarantorAddress?: string | null;
  area: CatalogueArea | null;
  coordinates: CatalogueCoordinates | null;
  source: CatalogueSourceMeta;
  images: CatalogueAssetPreview[];
  documents: CatalogueAssetPreview[];
  publicUrl: string | null;
  linkedAuctions: CatalogueLinkedAuction[];
  approvalSteps: CatalogueApprovalStep[];
  /** Same shape as a review case `mergedDraft.property`. */
  details?: ReviewPropertyDraft | null;
  /** Approved update waiting for a publisher: catalogue (before) vs approved (now) values. */
  pendingUpdate?: {
    reviewCaseId: string;
    reviewCaseVersion?: number;
    reviewReference: string;
    approvedAt: string;
    fields: UnionFieldValue[];
  } | null;
};

export type UnionFieldValue = {
  path: string;
  value?: unknown;
  catalogueValue?: unknown;
};

export type CatalogueAuctionListItem = {
  auctionId: string;
  publicId: string;
  reference: string;
  propertyId: string;
  propertyPublicId: string;
  propertyReference: string;
  propertyTitle: string;
  city: string | null;
  bankName: string | null;
  startsAt: string | null;
  reserveAmount: string | null;
  currency: string | null;
  status: AuctionStatus;
  overallApproval: CatalogueApprovalProgress;
  platform: string | null;
  updatedAt: string;
};

export type CatalogueSiblingAuction = {
  auctionId: string;
  publicId: string;
  reference: string;
  startsAt: string | null;
  status: AuctionStatus;
};

export type CatalogueApprovalStep = {
  name: string;
  status: string;
  decidedAt: string | null;
  decidedByName: string | null;
};

export type CatalogueAuctionDetail = CatalogueAuctionListItem & {
  publicationReviewCase?: PublicationReviewCase | null;
  generalOfficerName?: string | null;
  generalOfficerDesignation?: string | null;
  incrementPrice?: string | null;
  incrementPriceDuringExtension?: string | null;
  extensionTriggerWindowMinutes?: number | null;
  extensionDurationMinutes?: number | null;

  bankBranch: string | null;
  bankAddress?: string | null;
  branchIfsc?: string | null;
  legalAction?: string | null;
  sourceAuctionId?: string | null;
  indicativeMarketValue?: string | null;
  platformUrl: string | null;
  endsAt: string | null;
  emdAmount: string | null;
  emdStartsAt: string | null;
  emdDeadlineAt: string | null;
  inspectionAt: string | null;
  inspectionEndsAt: string | null;
  possessionStatus: string | null;
  authorisedOfficer: string | null;
  officerPhone: string | null;
  risks: string | null;
  dueDiligenceSummary: string | null;
  source: CatalogueSourceMeta;
  submittedAt: string | null;
  propertySummary: {
    title: string;
    addressLine: string;
    websiteState: WebsiteState;
    publicUrl: string | null;
  };
  siblingAuctions: CatalogueSiblingAuction[];
  approvalSteps: CatalogueApprovalStep[];
};

export type CatalogueListFacets = {
  propertyTypes?: string[];
  statuses?: AuctionStatus[];
  cities: string[];
  banks: string[];
  platforms: string[];
};
