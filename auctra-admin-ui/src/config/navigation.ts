export type AdminNavIcon =
  | "dashboard"
  | "review"
  | "intervention"
  | "unassignedLeads"
  | "auctions"
  | "properties"
  | "leads"
  | "groundStaff"
  | "bankOperators"
  | "adminUsers"
  | "referenceData"
  | "apiClients";

export type AdminNavItem = {
  href: string;
  label: string;
  icon: AdminNavIcon;
  badge?: number;
};

export type AdminNavSection = {
  id: string;
  label?: string;
  items: AdminNavItem[];
};

/** Live queue badge counts for the sidebar. Omit or 0 → no badge. */
export type AdminQueueBadges = {
  review?: number;
  properties?: number;
  auctions?: number;
  intervention?: number;
  unassignedLeads?: number;
};

export type QueueBadgesResult = {
  badges: AdminQueueBadges;
  unavailable: Array<keyof AdminQueueBadges>;
};

function badgeOrUndefined(value: number | undefined) {
  if (value == null || value <= 0) {
    return undefined;
  }
  return value;
}

export type AdminNavOptions = {
  canAccessCatalogue?: boolean;
  canReview?: boolean;
  canApprove?: boolean;
  canReadLeads?: boolean;
  canPublish?: boolean;
  canManageAccess?: boolean;
};

/** Grouped sidebar destinations that match the dashboard chrome. */
export function getAdminNavSections(
  badges: AdminQueueBadges = {},
  options: AdminNavOptions = {},
): AdminNavSection[] {
  const canAccessCatalogue = options.canAccessCatalogue ?? false;
  const canReview = options.canReview ?? true;
  const canApprove = options.canApprove ?? false;
  const canReadLeads = options.canReadLeads ?? true;
  const canPublish = options.canPublish ?? false;
  const canManageAccess = options.canManageAccess ?? false;
  const approveOnly = canApprove && !canReview;
  const showQueue = canReview || canApprove;

  const queueItems: AdminNavItem[] = [];
  if (showQueue && !(approveOnly && canAccessCatalogue)) {
    queueItems.push({
      href: approveOnly ? "/admin/review?inbox=approval" : "/admin/review",
      label: approveOnly ? "Awaiting approval" : "Review queue",
      icon: "review",
      badge: badgeOrUndefined(badges.review),
    });
  }
  if (canReview) {
    queueItems.push({
      href: "/admin/intervention",
      label: "Needs intervention",
      icon: "intervention",
      badge: badgeOrUndefined(badges.intervention),
    });
  }
  if (canReadLeads && !approveOnly) {
    queueItems.push({
      href: "/admin/unassigned-leads",
      label: "Unassigned leads",
      icon: "unassignedLeads",
      badge: badgeOrUndefined(badges.unassignedLeads),
    });
  }

  const catalogueItems: AdminNavItem[] = [
    ...(canAccessCatalogue
      ? [
          {
            href: "/admin/auctions",
            label: "Auctions",
            icon: "auctions" as const,
            badge: badgeOrUndefined(badges.auctions),
          },
        ]
      : []),
    ...(canAccessCatalogue || canPublish
      ? [
          {
            href: "/admin/properties",
            label: "Properties",
            icon: "properties" as const,
            badge: badgeOrUndefined(badges.properties),
          },
        ]
      : []),
    ...(canReadLeads && !approveOnly
      ? [
          {
            href: "/admin/leads",
            label: "Leads",
            icon: "leads" as const,
          },
        ]
      : []),
  ];

  const sections: AdminNavSection[] = [
    {
      id: "dashboard",
      items: [
        {
          href: "/admin",
          label: "Dashboard",
          icon: "dashboard",
        },
      ],
    },
  ];
  if (queueItems.length > 0) {
    sections.push({
      id: "queues",
      label: "Work queues",
      items: queueItems,
    });
  }
  if (catalogueItems.length > 0) {
    sections.push({
      id: "catalogue",
      label: "Catalogue",
      items: catalogueItems,
    });
  }
  if (canManageAccess) {
    sections.push(
      {
        id: "people",
        label: "People",
        items: [
          {
            href: "/admin/ground-staff",
            label: "Ground staff",
            icon: "groundStaff",
          },
          {
            href: "/admin/bank-operators",
            label: "Bank operators",
            icon: "bankOperators",
          },
          {
            href: "/admin/users",
            label: "Admin users",
            icon: "adminUsers",
          },
        ],
      },
      {
        id: "system",
        label: "System",
        items: [
          {
            href: "/admin/reference-data",
            label: "Reference data",
            icon: "referenceData",
          },
          {
            href: "/admin/api-clients",
            label: "API clients",
            icon: "apiClients",
          },
        ],
      },
    );
  }
  return sections;
}

/** Flattens grouped nav into a single list for titles and active matching. */
export function getFlatAdminNavItems(
  badges: AdminQueueBadges = {},
  options: AdminNavOptions = {},
): AdminNavItem[] {
  return getAdminNavSections(badges, options).flatMap(
    (section) => section.items,
  );
}

/** True when this href is the current admin destination. */
export function isAdminNavActive(pathname: string, href: string) {
  const path = href.split("?")[0] ?? href;
  if (path === "/admin") {
    return pathname === "/admin";
  }
  return pathname === path || pathname.startsWith(`${path}/`);
}

/**
 * True when the pathname is an admin record detail or editor workspace
 * where standard top navigation is replaced with a custom record header.
 */
export function isAdminDetailRoute(pathname: string): boolean {
  return (
    /^\/admin\/review\/[^/]+\/?$/.test(pathname) ||
    /^\/admin\/properties(\/case)?\/[^/]+\/?$/.test(pathname) ||
    /^\/admin\/auctions(\/case)?\/[^/]+\/?$/.test(pathname) ||
    /^\/admin\/properties\/[^/]+\/edit\/?$/.test(pathname) ||
    /^\/admin\/auctions\/[^/]+\/edit\/?$/.test(pathname)
  );
}
