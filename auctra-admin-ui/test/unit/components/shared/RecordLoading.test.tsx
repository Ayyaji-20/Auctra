import type { MouseEvent, ReactNode } from "react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { useNavigationProgress } from "@/components/shared/NavigationProgressBar";
import { handleRecordRowClick } from "@/hooks/useRecordNavigation";
import { PropertiesTable } from "@/features/properties/components/PropertiesTable";
import { AuctionsTable } from "@/features/auctions/components/AuctionsTable";
import { ReviewQueueTable } from "@/features/review/components/ReviewQueueTable";
import type { PropertyTableRow, AuctionTableRow } from "@/features/catalogue/lib/rows";
import type { ReviewQueueItem } from "@/lib/api/types/review";
import PropertyLoading from "@/app/admin/properties/loading";
import AuctionLoading from "@/app/admin/auctions/loading";
import ReviewLoading from "@/app/admin/review/loading";

const mocks = vi.hoisted(() => ({
  links: [] as Array<{ href: string; onNavigate?: () => void }>,
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
  usePathname: () => "/admin/properties",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    onNavigate,
    children,
  }: {
    href: string;
    onNavigate?: () => void;
    children: ReactNode;
  }) => {
    mocks.links.push({ href, onNavigate });
    return <a href={href}>{children}</a>;
  },
}));

const property: PropertyTableRow = {
  key: "property",
  href: "/admin/properties/one",
  title: "Property",
  subtitle: "PROP-1",
  propertyType: "RESIDENTIAL",
  bankName: null,
  auctionsLabel: "1 auction",
  auctionsDate: null,
  auctionsRelative: null,
  updatedAt: "2026-10-27T00:00:00Z",
};
const auction: AuctionTableRow = {
  key: "auction",
  href: "/admin/auctions/one",
  reference: "AUC-1",
  propertyTitle: "Property",
  propertyHint: "PROP-1",
  bankName: null,
  startsAt: null,
  reserveAmount: null,
  currency: null,
};
const review = {
  reviewCaseId: "case-one",
  reviewReference: "REV-1",
  propertyTitle: "Property",
  caseType: "CREATE",
  status: "OPEN",
  blockingCount: 0,
  warningCount: 0,
} as ReviewQueueItem;

beforeEach(() => {
  useNavigationProgress.getState().finishNavigation();
  mocks.links.length = 0;
  mocks.push.mockClear();
  vi.stubGlobal("window", {
    location: { pathname: "/admin/properties", search: "?tab=approved" },
    getSelection: () => null,
    open: vi.fn(),
  });
});
afterEach(() => vi.unstubAllGlobals());

function click(overrides: Record<string, unknown> = {}) {
  return {
    target: { closest: () => null },
    defaultPrevented: false,
    metaKey: false,
    ctrlKey: false,
    ...overrides,
  } as unknown as MouseEvent<HTMLElement>;
}

describe("record navigation loading", () => {
  it.each([
    ["properties", () => <PropertiesTable items={[property]} />],
    ["auctions", () => <AuctionsTable items={[auction]} />],
    [
      "review queue",
      () => <ReviewQueueTable items={[review]} returnTo="/admin/review" />,
    ],
  ] as const)("starts loading from %s record links", (_, render) => {
    renderToStaticMarkup(render());
    expect(mocks.links.length).toBeGreaterThan(0);
    for (const link of mocks.links) {
      useNavigationProgress.getState().finishNavigation();
      expect(link.onNavigate).toBeTypeOf("function");
      link.onNavigate!();
      expect(useNavigationProgress.getState()).toMatchObject({
        isNavigating: true,
        navigatingDirection: "record",
      });
    }
  });

  it("keeps loading on the origin route and clears it when the destination commits", () => {
    const state = useNavigationProgress.getState();
    state.startNavigation();
    state.finishIfRouteChanged("/admin/properties?tab=approved");
    expect(useNavigationProgress.getState().isNavigating).toBe(true);
    state.finishIfRouteChanged("/admin/properties/one");
    expect(useNavigationProgress.getState().isNavigating).toBe(false);
  });

  it("normalizes query encoding and detects query-only navigation", () => {
    window.location.search = "?q=two%20words";
    const state = useNavigationProgress.getState();
    state.startNavigation("next");
    state.finishIfRouteChanged("/admin/properties?q=two+words");
    expect(useNavigationProgress.getState().isNavigating).toBe(true);
    state.finishIfRouteChanged("/admin/properties?q=two+words&cursor=next");
    expect(useNavigationProgress.getState().isNavigating).toBe(false);
  });

  it("opens ordinary row clicks in the current tab", () => {
    const navigate = vi.fn();
    handleRecordRowClick(click(), property.href, navigate);
    expect(navigate).toHaveBeenCalledWith(property.href);
  });

  it.each(["ctrlKey", "metaKey"])(
    "preserves %s new-tab row clicks without starting loading",
    (key) => {
      const navigate = vi.fn();
      handleRecordRowClick(click({ [key]: true }), property.href, navigate);
      expect(window.open).toHaveBeenCalledWith(property.href, "_blank");
      expect(navigate).not.toHaveBeenCalled();
      expect(useNavigationProgress.getState().isNavigating).toBe(false);
    },
  );

  it("ignores nested controls, cancelled clicks and text selection", () => {
    const navigate = vi.fn();
    handleRecordRowClick(
      click({ target: { closest: () => ({}) } }),
      property.href,
      navigate,
    );
    handleRecordRowClick(
      click({ defaultPrevented: true }),
      property.href,
      navigate,
    );
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "selected text",
    } as Selection);
    handleRecordRowClick(click(), property.href, navigate);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([PropertyLoading, AuctionLoading, ReviewLoading])(
    "does not render a second indicator in the route fallback",
    (Loading) => {
      expect(renderToStaticMarkup(<Loading />)).toBe("");
    },
  );

  it("keeps the same navigation active while first-visit content streams", () => {
    const state = useNavigationProgress.getState();
    state.startNavigation("record");
    state.startRouteLoading();
    state.finishIfRouteChanged("/admin/auctions/one");
    expect(useNavigationProgress.getState()).toMatchObject({
      isNavigating: true,
      navigatingDirection: "record",
      loadingCount: 1,
      routeCommitted: true,
    });
    state.finishRouteLoading();
    expect(useNavigationProgress.getState()).toMatchObject({
      isNavigating: false,
      loadingCount: 0,
    });
  });

  it("handles the URL committing before the route fallback mounts", () => {
    const state = useNavigationProgress.getState();
    state.startNavigation();
    state.finishIfRouteChanged("/admin/review/one");
    state.startRouteLoading();
    expect(useNavigationProgress.getState().isNavigating).toBe(true);
    state.finishRouteLoading();
    expect(useNavigationProgress.getState().isNavigating).toBe(false);
  });

  it("waits for all streamed boundaries and preserves previous/next feedback", () => {
    const state = useNavigationProgress.getState();
    state.startNavigation("previous");
    state.startRouteLoading();
    state.startRouteLoading();
    state.finishIfRouteChanged("/admin/properties/previous");
    state.finishRouteLoading();
    expect(useNavigationProgress.getState()).toMatchObject({
      isNavigating: true,
      navigatingDirection: "previous",
      loadingCount: 1,
    });
    state.finishRouteLoading();
    expect(useNavigationProgress.getState().isNavigating).toBe(false);
  });

  it("keeps navigation pending if a fallback unmounts before the URL commits", () => {
    const state = useNavigationProgress.getState();
    state.startNavigation();
    state.startRouteLoading();
    state.finishRouteLoading();
    expect(useNavigationProgress.getState().isNavigating).toBe(true);
    state.finishIfRouteChanged("/admin/properties/one");
    expect(useNavigationProgress.getState().isNavigating).toBe(false);
  });
});
