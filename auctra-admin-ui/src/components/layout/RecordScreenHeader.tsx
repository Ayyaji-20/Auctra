"use client";

import type { ReactNode } from "react";
import { Menu } from "lucide-react";
import { appHeaderRowClass } from "@/components/layout/app-header-row";
import { Button } from "@/components/ui/button";
import { useUiStore } from "@/stores/ui-store";

type RecordScreenHeaderProps = {
  leading: ReactNode;
  trailing?: ReactNode;
  children?: ReactNode;
};

/** Breadcrumb bar plus title block for review, property, and auction records. */
export function RecordScreenHeader({
  leading,
  trailing,
  children,
}: RecordScreenHeaderProps) {
  const openMobileNav = useUiStore((state) => state.openMobileNav);

  return (
    <header className="contents shrink-0 border-b border-ink-200 bg-white md:block">
      <div
        className={`${appHeaderRowClass} sticky top-0 z-20 justify-between gap-3 bg-white px-4 md:static md:top-auto md:z-auto md:px-6`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="-ml-2 shrink-0 md:hidden"
            aria-label="Open navigation"
            onClick={openMobileNav}
          >
            <Menu className="size-5" />
          </Button>
          {leading}
        </div>
        {trailing ? (
          <div className="flex shrink-0 items-center gap-3">{trailing}</div>
        ) : null}
      </div>
      {children ? (
        <div className="border-b border-ink-200 bg-white px-4 py-4 md:border-b-0 md:px-6">
          {children}
        </div>
      ) : null}
    </header>
  );
}
