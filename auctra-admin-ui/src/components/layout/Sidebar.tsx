"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BookOpen,
  CircleUser,
  Clipboard,
  ClipboardList,
  Gavel,
  House,
  Inbox,
  KeyRound,
  Landmark,
  LayoutGrid,
  LogOut,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";
import { AuctraLogo } from "@/components/brand/AuctraLogo";
import {
  getAdminNavSections,
  isAdminNavActive,
  type AdminNavIcon,
  type AdminQueueBadges,
} from "@/config/navigation";
import { cn } from "cn";
import { appHeaderRowClass } from "@/components/layout/app-header-row";
import {
  canAccessCatalogue,
  canApproveCandidates,
  canManageAccess,
  canPublishProperties,
  canReadLeads,
  canReviewCandidates,
} from "@/lib/auth/permissions";
import { useAuthStore } from "@/stores/auth-store";
import { useSessionProfile } from "@/components/layout/SessionProfileProvider";
import { useUiStore } from "@/stores/ui-store";

const NAV_ICONS: Record<AdminNavIcon, LucideIcon> = {
  dashboard: LayoutGrid,
  review: ClipboardList,
  intervention: Inbox,
  unassignedLeads: Clipboard,
  auctions: Gavel,
  properties: House,
  leads: Users,
  groundStaff: UserRound,
  bankOperators: Landmark,
  adminUsers: CircleUser,
  referenceData: BookOpen,
  apiClients: KeyRound,
};

type SidebarProps = {
  className?: string;
  /** Shows the logo at the top — used in the mobile drawer and on detail layouts when TopBar is omitted. */
  showLogo?: boolean;
  /** Live queue counts; 0 / missing → badge hidden. */
  queueBadges?: AdminQueueBadges;
};

/** White sidebar with grouped nav, optional queue badges, and the signed-in operator. */
export function Sidebar({
  className,
  showLogo = false,
  queueBadges,
}: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const closeMobileNav = useUiStore((state) => state.closeMobileNav);
  const profile = useSessionProfile();
  const signOut = useAuthStore((state) => state.signOut);
  const groupCodes = profile?.groupCodes ?? [];
  const permissions = profile?.permissions ?? [];
  const showCatalogue = canAccessCatalogue(groupCodes, permissions);
  const canReview = canReviewCandidates(permissions);
  const canApprove = canApproveCandidates(permissions);
  const showLeads = canReadLeads(permissions);
  const showPublish = canPublishProperties(permissions);
  const showAdminAreas = canManageAccess(permissions);

  /** Clears the session and returns to login. */
  async function handleSignOut() {
    closeMobileNav();
    await signOut();
    router.replace("/login");
  }

  return (
    <nav
      className={cn(
        "flex h-full min-h-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground",
        className,
      )}
    >
      {showLogo ? (
        <div className={cn(appHeaderRowClass, "px-5")}>
          <Link
            href="/admin"
            className="flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            onClick={closeMobileNav}
          >
            <AuctraLogo
              className="text-brand"
              markClassName="size-7"
              wordmarkClassName="text-base tracking-[0.2em]"
            />
          </Link>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-3">
        {getAdminNavSections(queueBadges, {
          canAccessCatalogue: showCatalogue,
          canReview,
          canApprove,
          canReadLeads: showLeads,
          canPublish: showPublish,
          canManageAccess: showAdminAreas,
        }).map((section) => (
          <div key={section.id} className={section.label ? "mt-4" : undefined}>
            {section.label ? (
              <p className="px-3 pb-1 text-[11px] font-medium tracking-[0.16em] text-muted-foreground uppercase">
                {section.label}
              </p>
            ) : null}
            <ul className="flex flex-col gap-0.5">
              {section.items.map((item) => {
                const Icon = NAV_ICONS[item.icon];
                const isActive = isAdminNavActive(pathname, item.href);
                const showBadge = item.badge != null && item.badge > 0;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={closeMobileNav}
                      className={cn(
                        "flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
                        isActive
                          ? "bg-sidebar-accent text-sidebar-accent-foreground"
                          : "text-sidebar-foreground hover:bg-accent hover:text-accent-foreground",
                      )}
                    >
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      <span className="flex-1 truncate">{item.label}</span>
                      {showBadge ? (
                        <span
                          className={cn(
                            "rounded-full px-1.5 text-[11px] font-semibold tabular-nums",
                            isActive
                              ? "bg-sidebar-accent-foreground/15 text-sidebar-accent-foreground"
                              : "bg-queue-badge text-queue-badge-foreground",
                          )}
                        >
                          {item.badge}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {profile ? (
        <div className="flex h-14 shrink-0 items-center gap-2.5 border-t border-sidebar-border px-3">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground text-[10px] font-semibold text-background">
            {profile.initials}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold text-foreground">
              {profile.displayName}
            </p>
            <p className="truncate text-[11px] text-muted-foreground">
              {profile.roleLabel}
            </p>
          </div>
          <button
            type="button"
            aria-label="Sign out"
            onClick={handleSignOut}
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <LogOut className="size-3.5" />
          </button>
        </div>
      ) : null}
    </nav>
  );
}
