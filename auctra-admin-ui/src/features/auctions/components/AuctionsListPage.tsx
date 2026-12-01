import {
  parseAuctionCatalogueParams,
  toAuctionSearch,
  nextAuctionPageHref,
  previousAuctionPageHref,
  type AuctionCatalogueTab,
} from "@/features/catalogue/lib/params";
import { workflowAuctionRow } from "@/features/catalogue/lib/workflow";
import { CatalogueWorkflowPage } from "@/features/catalogue/components/CatalogueWorkflowPage";
import { AuctionsTable } from "@/features/auctions/components/AuctionsTable";
import { AuctionsToolbar } from "@/features/auctions/components/AuctionsToolbar";
import { AuctionsMobileControls } from "@/features/auctions/components/AuctionsMobileControls";

export function AuctionsListPage({
  raw,
}: {
  raw: Record<string, string | string[] | undefined>;
}) {
  const params = parseAuctionCatalogueParams(raw);
  const href = toAuctionSearch(params);
  return (
    <CatalogueWorkflowPage
      section="auctions"
      params={params}
      hasFilters={Boolean(
        params.q ||
        params.city ||
        params.bankName ||
        params.status ||
        params.platform ||
        params.auctionDateFrom ||
        params.auctionDateTo,
      )}
      noun={{ one: "auction", many: "auctions" }}
      tabHref={(tab) =>
        toAuctionSearch({
          ...params,
          tab: tab as AuctionCatalogueTab,
          cursor: "",
          cursorTrail: [],
        })
      }
      prevHref={previousAuctionPageHref(params)}
      nextHref={(cursor) => nextAuctionPageHref(params, cursor)}
      toolbar={(facets) => (
        <AuctionsToolbar
          params={params}
          cities={facets.cities}
          banks={facets.banks}
          platforms={facets.platforms}
          auctionStatuses={facets.auctionStatuses}
        />
      )}
      mobileControls={(facets, total) => (
        <AuctionsMobileControls
          params={params}
          total={total}
          cities={facets.cities}
          banks={facets.banks}
          platforms={facets.platforms}
          auctionStatuses={facets.auctionStatuses}
        />
      )}
      table={(items) => (
        <AuctionsTable
          items={items.map((item) => workflowAuctionRow(item, href))}
        />
      )}
    />
  );
}
