"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { create } from "zustand";
import { useUiStore } from "@/stores/ui-store";

type NavigationDirection = "previous" | "next" | "record";

type NavigationProgressState = {
  isNavigating: boolean;
  navigatingDirection: NavigationDirection | null;
  originRoute: string | null;
  routeCommitted: boolean;
  loadingCount: number;
  startRouteLoading: () => void;
  finishRouteLoading: () => void;
  startNavigation: (direction?: NavigationDirection) => void;
  finishNavigation: () => void;
  finishIfRouteChanged: (route: string) => void;
};

function routeKey(pathname: string, search: string) {
  const query = new URLSearchParams(search).toString();
  return pathname + (query ? `?${query}` : "");
}

const idle = {
  isNavigating: false,
  navigatingDirection: null,
  originRoute: null,
  routeCommitted: true,
  loadingCount: 0,
};

export const useNavigationProgress = create<NavigationProgressState>(
  (set, get) => ({
    ...idle,
    startNavigation: (direction = "record") =>
      set({
        isNavigating: true,
        routeCommitted: false,
        navigatingDirection: direction,
        originRoute:
          typeof window === "undefined"
            ? null
            : routeKey(window.location.pathname, window.location.search),
      }),
    finishNavigation: () => set(idle),
    startRouteLoading: () =>
      set((state) => ({
        loadingCount: state.loadingCount + 1,
        isNavigating: true,
        routeCommitted: state.isNavigating ? state.routeCommitted : true,
        navigatingDirection: state.navigatingDirection ?? "record",
      })),
    finishRouteLoading: () => {
      const state = get();
      const loadingCount = Math.max(0, state.loadingCount - 1);
      set(loadingCount === 0 && state.routeCommitted ? idle : { loadingCount });
    },
    finishIfRouteChanged: (route) => {
      const state = get();
      if (
        state.isNavigating &&
        state.originRoute !== null &&
        state.originRoute !== route
      )
        set(state.loadingCount > 0 ? { routeCommitted: true } : idle);
    },
  }),
);

function NavigationIndicator({ label }: { label: string }) {
  return (
    <>
      <div
        className="pointer-events-none fixed inset-x-0 top-0 z-[100]"
        role="progressbar"
        aria-label={label}
      >
        <div className="h-1 animate-pulse bg-gradient-to-r from-brand via-success-500 to-brand shadow-[0_0_8px_rgba(18,183,106,0.5)] motion-reduce:animate-none" />
      </div>
      <div
        role="status"
        className="pointer-events-none fixed inset-0 z-[95] flex items-center justify-center bg-white/40 backdrop-blur-[0.5px]"
      >
        <div className="flex flex-col items-center gap-3 rounded-2xl bg-white/95 px-6 py-5 shadow-xl ring-1 ring-ink-200">
          <span
            aria-hidden="true"
            className="size-10 animate-spin rounded-full border-3 border-brand-track border-t-brand"
          />
          <p className="text-xs font-semibold text-brand">{label}</p>
        </div>
      </div>
    </>
  );
}

/** Keep one indicator visible through navigation and streamed content loading. */
export function NavigationProgressBar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isNavigating = useNavigationProgress((state) => state.isNavigating);
  const direction = useNavigationProgress((state) => state.navigatingDirection);
  const finishIfRouteChanged = useNavigationProgress(
    (state) => state.finishIfRouteChanged,
  );
  const route = routeKey(pathname, searchParams.toString());
  const reviewOverlayActive = useUiStore(
    (state) => state.reviewOverlay.state !== "idle",
  );

  useEffect(() => {
    finishIfRouteChanged(route);
  }, [route, isNavigating, finishIfRouteChanged]);

  // The action overlay is already on screen. A second spinner would stack on it.
  if (!isNavigating || reviewOverlayActive) return null;
  const label =
    direction === "previous"
      ? "Loading previous record…"
      : direction === "next"
        ? "Loading next record…"
        : "Loading record…";
  return <NavigationIndicator label={label} />;
}

/** Register route loading with the shared indicator instead of rendering another. */
export function NavigationLoadingFallback() {
  const startRouteLoading = useNavigationProgress(
    (state) => state.startRouteLoading,
  );
  const finishRouteLoading = useNavigationProgress(
    (state) => state.finishRouteLoading,
  );
  useEffect(() => {
    startRouteLoading();
    return finishRouteLoading;
  }, [startRouteLoading, finishRouteLoading]);
  return null;
}
