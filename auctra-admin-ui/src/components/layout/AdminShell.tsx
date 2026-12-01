"use client";

import { useEffect, useRef, Suspense, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Sidebar } from "@/components/layout/Sidebar";
import { TopBar } from "@/components/layout/TopBar";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { QueueBadgesResult } from "@/config/navigation";
import { QueueBadgesProvider } from "@/components/layout/QueueBadgesProvider";
import { useQueueBadges } from "@/hooks/useQueueBadges";
import { SessionProfileProvider } from "@/components/layout/SessionProfileProvider";
import type { SessionProfile } from "@/lib/api/types/session";
import { SaveOverlay } from "@/components/shared/SaveOverlay";
import { ToastViewport } from "@/components/ui/toast";
import { NavigationProgressBar, useNavigationProgress } from "@/components/shared/NavigationProgressBar";
import { cn } from "cn";
import { isAdminDetailRoute } from "@/config/navigation";
import { useUiStore } from "@/stores/ui-store";

type AdminShellProps = {
  children: ReactNode;
  initialQueueBadges: QueueBadgesResult;
  profile: SessionProfile;
};

/** Automatically resets main scroll position to top when navigating or paginating. */
function MainScrollReset({
  targetRef,
}: {
  targetRef: React.RefObject<HTMLElement | null>;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (targetRef.current) {
      targetRef.current.scrollTop = 0;
    }
  }, [pathname, searchParams, targetRef]);

  return null;
}

/** Responsive admin chrome: header row, sidebar, and blank canvas. */
export function AdminShell({
  children,
  initialQueueBadges,
  profile,
}: AdminShellProps) {
  return (
    <SessionProfileProvider profile={profile}>
      <QueueBadgesProvider key={profile.email} initialResult={initialQueueBadges}>
        <AdminShellInner>{children}</AdminShellInner>
      </QueueBadgesProvider>
    </SessionProfileProvider>
  );
}

function AdminShellInner({ children }: { children: ReactNode }) {
  const { badges } = useQueueBadges();
  const pathname = usePathname();
  const mainRef = useRef<HTMLElement>(null);
  const isMobileNavOpen = useUiStore((state) => state.isMobileNavOpen);
  const closeMobileNav = useUiStore((state) => state.closeMobileNav);
  const reviewOverlay = useUiStore((state) => state.reviewOverlay);
  const hideReviewOverlay = useUiStore((state) => state.hideReviewOverlay);
  const routeLoadingCount = useNavigationProgress((state) => state.loadingCount);

  useEffect(() => {
    if (reviewOverlay.state === "idle" || !reviewOverlay.holdUntilPath) {
      return;
    }
    // Safety: never leave the spinner up if the next page never arrives.
    const safety = window.setTimeout(() => hideReviewOverlay(), 12000);
    return () => window.clearTimeout(safety);
  }, [
    reviewOverlay.holdUntilPath,
    reviewOverlay.state,
    hideReviewOverlay,
  ]);

  useEffect(() => {
    if (
      reviewOverlay.state === "idle" ||
      !reviewOverlay.holdUntilPath ||
      pathname !== reviewOverlay.holdUntilPath ||
      routeLoadingCount > 0
    ) {
      return;
    }
    const timer = window.setTimeout(() => hideReviewOverlay(), 280);
    return () => window.clearTimeout(timer);
  }, [
    pathname,
    routeLoadingCount,
    reviewOverlay.holdUntilPath,
    reviewOverlay.state,
    hideReviewOverlay,
  ]);

  // Close mobile nav on route change
  useEffect(() => {
    closeMobileNav();
  }, [pathname, closeMobileNav]);

  // Clear mobile modal state when resizing to desktop width
  useEffect(() => {
    function handleResize() {
      if (window.innerWidth >= 1024) {
        closeMobileNav();
      }
    }
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [closeMobileNav]);
  /** Detail pages with an internal scroll + sticky footer need a pinned flex main and logo in sidebar. */
  const isDetailLayout = isAdminDetailRoute(pathname);

  return (
    <div className="fixed inset-0 flex flex-col overflow-hidden bg-canvas">
      <Suspense fallback={null}>
        <NavigationProgressBar />
        <MainScrollReset targetRef={mainRef} />
      </Suspense>
      <TopBar />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="hidden w-[248px] shrink-0 self-stretch border-r border-sidebar-border bg-sidebar md:flex md:flex-col min-h-0">
          <Sidebar
            className="h-full w-full min-h-0 flex-1 border-r-0"
            showLogo={isDetailLayout}
            queueBadges={badges}
          />
        </aside>
        <Sheet
          open={isMobileNavOpen}
          onOpenChange={(open) => {
            if (!open) {
              closeMobileNav();
            }
          }}
        >
          <SheetContent
            side="left"
            showCloseButton={false}
            className="h-full w-72 p-0 md:hidden"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>Navigation</SheetTitle>
              <SheetDescription>Admin section links</SheetDescription>
            </SheetHeader>
            <Sidebar showLogo queueBadges={badges} />
          </SheetContent>
        </Sheet>
        <main
          ref={mainRef}
          className={cn(
            "min-h-0 min-w-0 flex-1",
            isDetailLayout
              ? "flex flex-col overflow-x-hidden overflow-y-hidden"
              : "overflow-y-auto overscroll-contain px-3 pb-6 sm:px-4 md:px-6",
          )}
        >
          {children}
        </main>
      </div>
      <SaveOverlay
        state={reviewOverlay.state}
        pendingLabel={reviewOverlay.pendingLabel}
        doneLabel={reviewOverlay.doneLabel}
      />
      <ToastViewport />
    </div>
  );
}
