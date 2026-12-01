import { create } from "zustand";

export type ReviewOverlayState = "idle" | "saving" | "saved";

type ReviewOverlay = {
  state: ReviewOverlayState;
  pendingLabel: string;
  doneLabel: string;
  holdUntilPath: string | null;
};

type UiState = {
  isMobileNavOpen: boolean;
  openMobileNav: () => void;
  closeMobileNav: () => void;
  reviewOverlay: ReviewOverlay;
  showReviewOverlay: (overlay: Partial<ReviewOverlay> & { state: ReviewOverlayState }) => void;
  hideReviewOverlay: () => void;
};

const IDLE_OVERLAY: ReviewOverlay = {
  state: "idle",
  pendingLabel: "Saving…",
  doneLabel: "Saved",
  holdUntilPath: null,
};

/** Holds mobile drawer open/close state for the admin shell. */
export const useUiStore = create<UiState>((set) => ({
  isMobileNavOpen: false,
  openMobileNav: () => set({ isMobileNavOpen: true }),
  closeMobileNav: () => set({ isMobileNavOpen: false }),
  reviewOverlay: IDLE_OVERLAY,
  showReviewOverlay: (overlay) =>
    set((current) => ({
      reviewOverlay: { ...current.reviewOverlay, ...overlay },
    })),
  hideReviewOverlay: () => set({ reviewOverlay: IDLE_OVERLAY }),
}));

export function showSavingOverlay(pendingLabel: string) {
  useUiStore
    .getState()
    .showReviewOverlay({ state: "saving", pendingLabel, holdUntilPath: null });
}

export function hideSavingOverlay() {
  useUiStore.getState().hideReviewOverlay();
}

/** Keeps the saving overlay up until `href` renders, so the route loader doesn't stack on it. */
export function navigateUnderOverlay(
  navigate: (href: string) => void,
  href: string,
  pendingLabel?: string,
) {
  useUiStore.getState().showReviewOverlay({
    state: "saving",
    ...(pendingLabel ? { pendingLabel } : {}),
    holdUntilPath: new URL(href, window.location.origin).pathname,
  });
  navigate(href);
}
