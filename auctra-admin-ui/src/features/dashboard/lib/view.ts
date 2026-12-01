import type { MobileQueueCard } from "@/features/dashboard/components/MobileQueueCards";
import type { DashboardAccess } from "@/features/dashboard/lib/access";

export type SummaryCardSource =
  | "toReview"
  | "needsCorrection"
  | "awaitingApproval"
  | "published"
  | "readyToPublish"
  | "unpublished"
  | "archived"
  | "catalogueProperties"
  | "catalogueAuctions";

export type SummaryCardView = {
  href: string | null;
  value: string;
  label: string;
  detail: string;
  source: SummaryCardSource;
};

export type StewardQueueCounts = {
  toReview: number;
  needsCorrection: number;
  awaitingApproval: number;
};

/** Time-of-day greeting used on the steward dashboard. */
export function greetingForHour(hour: number) {
  if (hour < 12) {
    return "Good morning";
  }
  if (hour < 17) {
    return "Good afternoon";
  }
  return "Good evening";
}

/** Steward dashboard cards: review desk vs approval desk (not blended OPEN count). */
export function toStewardSummaryCards(
  counts: StewardQueueCounts,
): SummaryCardView[] {
  return [
    {
      href: "/admin/review",
      value: String(counts.toReview),
      label: "awaiting review",
      detail: "Steward To review queue",
      source: "toReview",
    },
    {
      href: "/admin/review?view=needs-correction",
      value: String(counts.needsCorrection),
      label: "need correction",
      detail: "Sent back from approval",
      source: "needsCorrection",
    },
    {
      href: "/admin/properties?tab=awaiting",
      value: String(counts.awaitingApproval),
      label: "awaiting approval",
      detail: "Approve from Properties",
      source: "awaitingApproval",
    },
  ];
}

export type PublisherQueueCounts = {
  published: number;
  ready: number;
  unpublished: number;
  archived: number;
};

/** Publisher dashboard cards for the publishing desks. */
export function toPublisherSummaryCards(
  counts: PublisherQueueCounts,
): SummaryCardView[] {
  return [
    {
      href: "/admin/properties?desk=published",
      value: String(counts.published),
      label: "published",
      detail: "Currently published",
      source: "published",
    },
    {
      href: "/admin/properties?desk=ready",
      value: String(counts.ready),
      label: "ready to publish",
      detail: "Draft, approvals complete",
      source: "readyToPublish",
    },
    {
      href: "/admin/properties?desk=unpublished",
      value: String(counts.unpublished),
      label: "unpublished",
      detail: "Taken down, still a draft",
      source: "unpublished",
    },
    {
      href: "/admin/properties?desk=archived",
      value: String(counts.archived),
      label: "archived",
      detail: "Retired, cannot publish again",
      source: "archived",
    },
  ];
}

export type DashboardCounts = {
  toReview: number;
  needsCorrection: number;
  awaitingApproval: number;
  intervention: number;
  leads: number;
  properties: number;
  auctions: number;
  published: number;
  ready: number;
  unpublished: number;
  archived: number;
};

/** Every card on the dashboard for this operator's widgets. */
export function dashboardCards(access: DashboardAccess, counts: DashboardCounts) {
  const reviewCards = access.canReview
    ? toStewardSummaryCards(counts).filter(
        (card) => access.showApproval || card.source !== "awaitingApproval",
      )
    : [];
  const approvalOnlyCards: SummaryCardView[] =
    !access.canReview && access.canApprove
      ? [
          {
            href: access.approvalHref,
            value: String(counts.awaitingApproval),
            label: "awaiting approval",
            detail: "Cases waiting for your group",
            source: "awaitingApproval",
          },
        ]
      : [];
  const catalogueCards: SummaryCardView[] = access.showCatalogue
    ? [
        {
          href: "/admin/properties",
          value: String(counts.properties),
          label: "properties",
          detail: "Catalogue properties",
          source: "catalogueProperties",
        },
        {
          href: "/admin/auctions",
          value: String(counts.auctions),
          label: "auctions",
          detail: "Catalogue auctions",
          source: "catalogueAuctions",
        },
      ]
    : [];
  const publishCards = access.canPublish ? toPublisherSummaryCards(counts) : [];

  const queueCards: MobileQueueCard[] = [
    ...(access.canReview
      ? [
          {
            href: "/admin/review",
            value: String(counts.toReview),
            label: "awaiting review",
            icon: "review" as const,
          },
        ]
      : access.canApprove
        ? [
            {
              href: access.approvalHref,
              value: String(counts.awaitingApproval),
              label: "awaiting approval",
              icon: "review" as const,
            },
          ]
        : []),
    ...(access.showIntervention
      ? [
          {
            href: "/admin/intervention",
            value: String(counts.intervention),
            label: "missing from source",
            icon: "intervention" as const,
          },
        ]
      : []),
    ...(access.showLeads
      ? [
          {
            href: "/admin/unassigned-leads",
            value: String(counts.leads),
            label: "unassigned leads",
            icon: "leads" as const,
          },
        ]
      : []),
  ];

  return {
    summaryCards: [
      ...reviewCards,
      ...approvalOnlyCards,
      ...(access.canReview ? [] : catalogueCards),
      ...publishCards,
    ],
    catalogueCards,
    catalogueQueueCards: [
      {
        href: "/admin/properties",
        value: String(counts.properties),
        label: "properties",
        icon: "properties" as const,
      },
      {
        href: "/admin/auctions",
        value: String(counts.auctions),
        label: "auctions",
        icon: "auctions" as const,
      },
    ],
    queueCards,
  };
}
