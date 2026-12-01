import type { WebsiteVisibility } from "@/lib/api/resources/catalogue-workflow";
import type {
  PublishingStatus,
  WebsiteState,
} from "@/lib/api/types/catalogue";

export type PropertyTableRow = {
  key: string;
  href: string;
  title: string;
  subtitle: string;
  propertyType: string;
  bankName: string | null;
  auctionsLabel: string;
  auctionsDate: string | null;
  auctionsRelative: string | null;
  approvalCompleted?: number;
  approvalTotal?: number;
  approvalSteps?: Array<"APPROVED" | "PENDING" | "REJECTED">;
  websiteState?: WebsiteState;
  publishingStatus?: PublishingStatus;
  updateReady?: boolean;
  websiteText?: string;
  updatedAt: string;
  isUpdate?: boolean;
  websiteVisibility?: WebsiteVisibility;
};

export type AuctionTableRow = {
  key: string;
  href: string;
  reference: string;
  propertyTitle: string;
  propertyHint: string;
  bankName: string | null;
  startsAt: string | null;
  reserveAmount: string | null;
  currency: string | null;
  approvalCompleted?: number;
  approvalTotal?: number;
  approvalSteps?: Array<"APPROVED" | "PENDING" | "REJECTED">;
  isUpdate?: boolean;
  websiteVisibility?: WebsiteVisibility;
};
