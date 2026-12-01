"use client";

import { Suspense } from "react";
import Link from "next/link";
import { Menu } from "lucide-react";
import { cn } from "cn";
import { usePathname } from "next/navigation";
import { AuctraLogo } from "@/components/brand/AuctraLogo";
import {
  hasListingTopSearch,
  ListingTopSearch,
} from "@/components/layout/ListingTopSearch";
import { Button } from "@/components/ui/button";
import {
  getFlatAdminNavItems,
  isAdminDetailRoute,
  isAdminNavActive,
} from "@/config/navigation";
import { useUiStore } from "@/stores/ui-store";

/** Resolves the current admin page title from the nav config. */
function getPageTitle(pathname: string) {
  return (
    getFlatAdminNavItems(
      {},
      {
        canAccessCatalogue: true,
        canReview: true,
        canApprove: true,
        canReadLeads: true,
        canPublish: true,
        canManageAccess: true,
      },
    ).find((item) => isAdminNavActive(pathname, item.href))?.label ?? "Admin"
  );
}

/** Full-width header with logo column, divider, title, and list search. */
export function TopBar() {
  const pathname = usePathname();
  const openMobileNav = useUiStore((state) => state.openMobileNav);

  if (isAdminDetailRoute(pathname)) {
    return null;
  }

  return (
    <header className="sticky top-0 z-10 flex h-14 shrink-0 items-stretch border-b border-sidebar-border bg-background">
      <div className="hidden w-[248px] shrink-0 items-center border-r border-sidebar-border px-5 md:flex">
        <Link
          href="/admin"
          className="flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <AuctraLogo
            className="text-brand"
            markClassName="size-7"
            wordmarkClassName="text-base tracking-[0.2em]"
          />
        </Link>
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2 px-3 sm:gap-3 sm:px-4 md:px-6">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="shrink-0 md:hidden"
          aria-label="Open navigation"
          onClick={openMobileNav}
        >
          <Menu />
        </Button>
        <h1
          className="min-w-0 truncate text-base font-semibold text-foreground md:text-lg"
        >
          {getPageTitle(pathname)}
        </h1>
        <div className="flex-1" />
        <Suspense fallback={null}>
          <ListingTopSearch />
        </Suspense>
      </div>
    </header>
  );
}
