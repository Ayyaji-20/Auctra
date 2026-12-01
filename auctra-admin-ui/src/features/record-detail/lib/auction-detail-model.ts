import { displayOrDash } from "@/features/catalogue/lib/format";
import { feedbackForSubject } from "@/features/review/lib/subject-feedback";
import { reviewCaseSourceMetadata } from "@/features/review/lib/source-metadata";
import {
  updateOfProperty,
  type UpdateOfProperty,
} from "@/features/catalogue/components/UpdateOfPropertyNotice";
import type {
  CatalogueAuctionDetail,
  CatalogueSiblingAuction,
  WebsiteState,
} from "@/lib/api/types/catalogue";
import type {
  ReviewCaseApprovalFeedback,
  ReviewCaseDetail,
} from "@/lib/api/types/review";
import { recordCodeFromSubjectKey } from "@/features/review/lib/format";

export type AuctionDetailApprovalStep = {
  name: string;
  status: string;
  decidedAt: string | null;
  decidedByName: string | null;
};

export type AuctionDetailModel = {
  reference: string;
  statusLabel: string;
  auctionStatus: string | null;
  startsAt: string | null;
  endsAt: string | null;
  reserveAmount: string | null;
  currency: string | null;
  indicativeMarketValue: string | null;
  emdAmount: string | null;
  emdStartsAt: string | null;
  emdDeadlineAt: string | null;
  inspectionAt: string | null;
  inspectionEndsAt: string | null;
  bankName: string | null;
  bankBranch: string | null;
  bankAddress: string | null;
  branchIfsc: string | null;
  platform: string | null;
  platformUrl: string | null;
  possessionStatus: string | null;
  legalAction: string | null;
  sourceAuctionId: string | null;
  officerDesignation: string | null;
  incrementPrice: string | null;
  incrementPriceDuringExtension: string | null;
  extensionTriggerWindowMinutes: number | null;
  extensionDurationMinutes: number | null;
  authorisedOfficer: string | null;
  officerPhone: string | null;
  sourceCode: string | null;
  sourceId: string | null;
  submittedAt: string | null;
  risks: string | null;
  dueDiligenceSummary: string | null;
  propertyTitle: string;
  propertyReference: string | null;
  propertyAddress: string | null;
  propertyCity: string | null;
  propertyHref: string | null;
  propertyCoverUrl: string | null;
  propertyWebsiteState: WebsiteState | null;
  propertyApproved: boolean;
  siblingAuctions: CatalogueSiblingAuction[];
  approvalSteps: AuctionDetailApprovalStep[];
  approvalCompleted: number;
  approvalTotal: number;
  /**
   * `rejected` / `returned`: the round has ended, so the Approvals card shows
   * only the decision messages, not the per-group step list.
   */
  approvalOutcome: "rejected" | "returned" | null;
  feedbackItems: ReviewCaseApprovalFeedback[];
  leadCount: number;
  updateOf: UpdateOfProperty | null;
};

export function auctionDetailFromCatalogue(
  auction: CatalogueAuctionDetail,
  statusLabel: string,
  propertyCoverUrl: string | null = null,
): AuctionDetailModel {
  return {
    reference: auction.reference,
    statusLabel,
    auctionStatus: auction.status,
    startsAt: auction.startsAt,
    endsAt: auction.endsAt,
    reserveAmount: auction.reserveAmount,
    currency: auction.currency,
    indicativeMarketValue: auction.indicativeMarketValue ?? null,
    emdAmount: auction.emdAmount,
    emdStartsAt: auction.emdStartsAt ?? null,
    emdDeadlineAt: auction.emdDeadlineAt,
    inspectionAt: auction.inspectionAt,
    inspectionEndsAt: auction.inspectionEndsAt,
    bankName: auction.bankName,
    bankBranch: auction.bankBranch,
    bankAddress: auction.bankAddress ?? null,
    branchIfsc: auction.branchIfsc ?? null,
    platform: auction.platform,
    platformUrl: auction.platformUrl,
    possessionStatus: auction.possessionStatus,
    legalAction: auction.legalAction ?? null,
    sourceAuctionId: auction.sourceAuctionId ?? null,
    officerDesignation:
      [auction.generalOfficerName, auction.generalOfficerDesignation]
        .filter(Boolean)
        .join(" — ") || null,
    incrementPrice: auction.incrementPrice ?? null,
    incrementPriceDuringExtension:
      auction.incrementPriceDuringExtension ?? null,
    extensionTriggerWindowMinutes:
      auction.extensionTriggerWindowMinutes ?? null,
    extensionDurationMinutes: auction.extensionDurationMinutes ?? null,
    authorisedOfficer: auction.authorisedOfficer,
    officerPhone: auction.officerPhone,
    sourceCode: auction.source.sourceCode,
    sourceId: auction.source.sourceId,
    submittedAt: auction.submittedAt,
    risks: auction.risks,
    dueDiligenceSummary: auction.dueDiligenceSummary,
    propertyTitle: auction.propertyTitle,
    propertyReference: auction.propertyReference,
    propertyAddress: auction.propertySummary.addressLine,
    propertyCity: auction.city,
    propertyHref: `/admin/properties/${auction.propertyPublicId}`,
    propertyCoverUrl,
    propertyWebsiteState: auction.propertySummary.websiteState,
    propertyApproved: true,
    siblingAuctions: auction.siblingAuctions,
    approvalSteps: deduplicateStepsByName(auction.approvalSteps ?? []).map(
      (step) => ({
        ...step,
        decidedByName: step.decidedByName ?? null,
      }),
    ),
    approvalCompleted: auction.overallApproval.completed,
    approvalTotal:
      auction.overallApproval.total > 0
        ? auction.overallApproval.total
        : deduplicateStepsByName(auction.approvalSteps ?? []).length,
    approvalOutcome: null,
    feedbackItems: [],
    leadCount: 0,
    updateOf: null,
  };
}

export function propertyCaseAuctionHref(detail: ReviewCaseDetail) {
  if (detail.existingCatalogue?.auction?.publicId) {
    return `/admin/auctions/${detail.existingCatalogue.auction.publicId}`;
  }
  return `/admin/auctions/case/${detail.reviewCase.id}`;
}

export function auctionDetailFromCase(
  detail: ReviewCaseDetail,
  statusLabel: string,
): AuctionDetailModel {
  const source = reviewCaseSourceMetadata(detail);
  const property = detail.mergedDraft?.property;
  const auction = detail.mergedDraft?.auction;
  const address = property?.address;
  const allSteps = detail.approval?.items ?? [];
  const activeCycle =
    detail.approval?.cycle ??
    (allSteps.length > 0 ? Math.max(...allSteps.map((s) => s.cycle ?? 0)) : 0);
  const cycleSteps =
    activeCycle > 0
      ? allSteps.filter((step) => step.cycle === activeCycle)
      : allSteps;
  const steps = deduplicateStepsByName(cycleSteps);
  const approvalCompleted = steps.filter(
    (step) => step.status === "APPROVED",
  ).length;
  const feedbackItems: ReviewCaseApprovalFeedback[] = feedbackForSubject(
    detail.approval?.feedbackItems?.length
      ? detail.approval.feedbackItems
      : detail.approval?.feedback
        ? [detail.approval.feedback]
        : [],
    "AUCTION",
  );
  const approvalOutcome: AuctionDetailModel["approvalOutcome"] =
    detail.reviewCase.status === "REJECTED"
      ? "rejected"
      : feedbackItems.some(
            (item) =>
              item.kind === "REQUEST_CHANGES" && item.cycle === activeCycle,
          ) && !detail.approval?.approvalInProgress
        ? "returned"
        : null;

  return {
    reference:
      detail.reviewCase.reviewReference ??
      recordCodeFromSubjectKey(detail.reviewCase.reviewSubjectKey),
    statusLabel,
    auctionStatus: auction?.status ?? null,
    startsAt: auction?.auctionStartsAt ?? null,
    endsAt: auction?.auctionEndsAt ?? null,
    reserveAmount: auction?.reservePrice?.amount ?? null,
    currency: auction?.reservePrice?.currency ?? null,
    indicativeMarketValue:
      typeof auction?.indicativeMarketValue === "object" &&
      auction?.indicativeMarketValue
        ? ((auction.indicativeMarketValue as any).amount ?? null)
        : auction?.indicativeMarketValue
          ? String(auction.indicativeMarketValue)
          : null,
    emdAmount: auction?.emdAmount?.amount ?? null,
    emdStartsAt: auction?.emdStartsAt ?? null,
    emdDeadlineAt: auction?.emdDeadlineAt ?? null,
    inspectionAt: auction?.inspectionAt ?? null,
    inspectionEndsAt: auction?.inspectionEndsAt ?? null,
    bankName: auction?.bankName ?? null,
    bankBranch: auction?.bankBranch ?? null,
    bankAddress: auction?.bankAddress ?? null,
    branchIfsc: auction?.branchIfsc ?? null,
    platform: source.sourceCode ?? null,
    platformUrl: source.sourceUrl ?? null,
    possessionStatus: property?.possessionStatus ?? null,
    legalAction: auction?.legalAction ?? null,
    sourceAuctionId: auction?.sourceAuctionId ?? null,
    officerDesignation:
      [auction?.generalOfficerName, auction?.generalOfficerDesignation]
        .filter(Boolean)
        .join(" — ") || null,
    incrementPrice: auction?.incrementPrice?.amount ?? null,
    incrementPriceDuringExtension:
      auction?.incrementPriceDuringExtension?.amount ?? null,
    extensionTriggerWindowMinutes:
      auction?.extensionTriggerWindowMinutes ?? null,
    extensionDurationMinutes: auction?.extensionDurationMinutes ?? null,
    authorisedOfficer:
      auction?.authorisedOfficer ?? auction?.contactName ?? null,
    officerPhone: auction?.officerPhone ?? auction?.contactPhone ?? null,
    sourceCode: source.sourceCode ?? null,
    sourceId: source.sourceId ?? null,
    submittedAt:
      detail.approval?.submittedForApprovalAt ?? source.observedAt ?? null,
    risks: null,
    dueDiligenceSummary: null,
    propertyTitle:
      property?.title ??
      detail.existingCatalogue?.property?.title ??
      "Property",
    propertyReference: null,
    propertyAddress:
      [address?.line1, address?.city].filter(Boolean).join(", ") || null,
    propertyCity: address?.city ?? null,
    propertyHref: detail.existingCatalogue?.property?.publicId
      ? `/admin/properties/${detail.existingCatalogue.property.publicId}`
      : `/admin/properties/case/${detail.reviewCase.id}`,
    propertyCoverUrl: detail.images?.find((image) => image.url)?.url ?? null,
    propertyWebsiteState: null,
    propertyApproved: false,
    siblingAuctions: [],
    approvalSteps: steps.map((step) => ({
      name: step.name,
      status: step.status,
      decidedAt: step.decidedAt,
      decidedByName: step.decidedByName ?? null,
    })),
    approvalCompleted,
    approvalTotal: steps.length,
    approvalOutcome,
    feedbackItems,
    leadCount: 0,
    updateOf: updateOfProperty(detail),
  };
}

function deduplicateStepsByName<T extends { name: string }>(steps: T[]): T[] {
  const seen = new Set<string>();
  return steps.filter((step) => {
    if (seen.has(step.name)) {
      return false;
    }
    seen.add(step.name);
    return true;
  });
}

export function auctionHeaderSubline(model: AuctionDetailModel) {
  const location = [model.propertyTitle, model.propertyCity]
    .filter(Boolean)
    .join(", ");
  const forProperty = [model.propertyReference, location]
    .filter(Boolean)
    .join(" · ");
  const bank = displayOrDash(model.bankName);
  if (!forProperty) {
    return bank === "—" ? null : bank;
  }
  return `For ${forProperty} — ${bank}`;
}
