from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import ClassVar
from urllib.parse import urlencode

from config.settings import Settings
from models.auction import AuctionSubmission
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.c1_bankeauction.config import C1Config, load_c1_config
from scrapers.sources.c1_bankeauction.constants import (
    DETAIL_PATH,
    LISTING_PATH,
    MAX_LEAF_COUNT,
    SITE_ORIGIN,
    SOURCE_NAME,
    STATES,
)
from scrapers.sources.c1_bankeauction.detail import DetailPage, parse_detail_page
from scrapers.sources.c1_bankeauction.documents import (
    MAX_ZIP_BYTES,
    NoticeBundle,
    NoticeError,
    extract_notice_pdfs,
)
from scrapers.sources.c1_bankeauction.listing import (
    ListingFormatError,
    ListingPage,
    ListingRow,
    listing_form,
    listing_query,
    parse_listing_response,
    unfiltered_query,
)
from scrapers.sources.c1_bankeauction.mapping import MappingIssue, map_c1_auction
from scrapers.sources.c1_bankeauction.paging import page_leaf
from scrapers.sources.c1_bankeauction.price_split import TOP_PAISE, Leaf, plan_leaves
from scrapers.sources.c1_bankeauction.urls import canonical_detail_url, detail_fetch_url
from utils.binary_http import OversizedAssetError, download_bytes
from utils.http_client import HttpError, HttpResponse
from utils.rate_limiter import RequestPace, TieredRateLimiter

USER_AGENT = "auctra-scrapers/c1-bankeauction"


class _PacedLimiter:
    """Lets BaseScraper.fetch's single rate-limit hook use listing vs detail pacing."""

    def __init__(self, tiered: TieredRateLimiter) -> None:
        self.tiered = tiered
        self.pace: RequestPace = "listing"

    def wait(self, *, should_stop: Callable[[], bool] | None = None) -> None:
        self.tiered.wait(pace=self.pace, should_stop=should_stop)


@dataclass
class DiscoveryResult:
    total: int
    rows: list[ListingRow]
    problems: list[str] = field(default_factory=list)
    # Sum of the per-state counts. Can differ from total because auctions open and close
    # during the hours-long crawl, so a gap is logged, not treated as a problem.
    state_total: int = 0

    @property
    def is_complete(self) -> bool:
        return not self.problems


class C1Scraper(BaseScraper):
    """C1 Bankeauctions: discover() finds every live auction; process() maps one."""

    scraper_name: ClassVar[str] = SOURCE_NAME
    endpoint: ClassVar[str] = SITE_ORIGIN
    requires_api_key: ClassVar[bool] = False

    def __init__(self, settings: Settings, *, source_config: C1Config | None = None) -> None:
        self.source_config = source_config or load_c1_config(settings)
        super().__init__(settings)
        self.rate_limiter = _PacedLimiter(  # type: ignore[assignment]
            TieredRateLimiter(
                listing_delay_seconds=self.source_config.listing_request_delay_seconds,
                detail_delay_seconds=self.source_config.detail_request_delay_seconds,
                jitter_min_seconds=self.source_config.jitter_min_seconds,
                jitter_max_seconds=self.source_config.jitter_max_seconds,
            )
        )
        self.download = download_bytes  # swapped out in tests

    def build_headers(self) -> dict[str, str]:
        return {"User-Agent": USER_AGENT, "Accept": "*/*"}

    def paced_fetch(self, path: str, *, pace: RequestPace, **kwargs) -> HttpResponse:
        self.rate_limiter.pace = pace  # type: ignore[attr-defined]
        return self.fetch(path, **kwargs)

    # Listing

    def _listing(self, query: dict[str, str], offset: int) -> ListingPage:
        path = f"{LISTING_PATH}?{urlencode(query)}"
        response = self.paced_fetch(
            path, pace="listing", method="POST", form_data=listing_form(offset)
        )
        try:
            return parse_listing_response(response.text)
        except ListingFormatError as exc:
            raise ScrapeError(f"Unexpected listing response at offset {offset}: {exc}") from exc

    def listing_page(
        self, lo_paise: int, hi_paise: int, offset: int, *, state: str = "null"
    ) -> ListingPage:
        return self._listing(listing_query(lo_paise, hi_paise, state), offset)

    def first_page(self, lo_paise: int, hi_paise: int, *, state: str = "null") -> ListingPage:
        return self.listing_page(lo_paise, hi_paise, 0, state=state)

    def live_total(self) -> int:
        return self._listing(unfiltered_query(), 0).count

    # Detail

    def fetch_detail(self, product_id: str) -> DetailPage:
        response = self.paced_fetch(DETAIL_PATH.format(product_id=product_id), pace="detail")
        return parse_detail_page(response.text)

    # NIT sale notice

    def fetch_notice(self, zip_url: str, product_id: str) -> NoticeBundle:
        """Download one NIT zip and return the PDFs inside.

        The site serves these only with the auction's detail page as Referer, the way a
        browser click does.used for NIT zips only.
        """
        self.rate_limiter.pace = "detail"  # type: ignore[attr-defined]
        self.rate_limiter.wait(should_stop=self.rate_limit_should_stop)
        self.logger.info("Fetching NIT: %s", zip_url)
        try:
            data = self.download(
                zip_url,
                headers={"User-Agent": USER_AGENT, "Referer": detail_fetch_url(product_id)},
                timeout=self.settings.http_timeout,
                max_bytes=MAX_ZIP_BYTES,
            )
        except (HttpError, OversizedAssetError) as exc:
            raise ScrapeError(f"NIT download failed for {zip_url}: {exc}") from exc
        try:
            return extract_notice_pdfs(data)
        except NoticeError as exc:
            raise ScrapeError(f"NIT {zip_url} unusable: {exc}") from exc

    # The two jobs the daemon and worker split between them

    def discover(self, *, limit: int | None = None) -> DiscoveryResult:
        """Every live auction row, found state by state so each row carries its state."""
        limit = limit or self.source_config.max_listings
        result = DiscoveryResult(total=self.live_total(), rows=[])
        seen: set[str] = set()

        for state_id, state_name in STATES:
            wanted = limit - len(result.rows) if limit else None
            for row in self._discover_state(state_id, state_name, result, wanted):
                if row.event_id in seen:
                    continue
                seen.add(row.event_id)
                result.rows.append(replace(row, state=state_name))
                if limit and len(result.rows) >= limit:
                    result.problems.append(f"stopped at the {limit}-listing cap")
                    return result

        if result.state_total != result.total:
            self.logger.warning(
                "States add up to %d auctions, live total was %d at the start",
                result.state_total,
                result.total,
            )
        return result

    def _discover_state(
        self, state_id: str, state_name: str, result: DiscoveryResult, wanted: int | None = None
    ) -> list[ListingRow]:
        """One state's rows: paged directly up to 1000 auctions, split by price above that."""
        whole_query = unfiltered_query(state_id)
        whole = self._listing(whole_query, 0)
        result.state_total += whole.count
        if whole.count == 0:
            return []
        if wanted is not None and len(whole.rows) >= wanted:
            return whole.rows  # a capped development run already has enough

        if whole.count <= MAX_LEAF_COUNT:
            leaves = [Leaf(0, TOP_PAISE, whole.count, whole.rows)]

            def fetch(_lo: int, _hi: int, offset: int) -> ListingPage:
                return self._listing(whole_query, offset)
        else:
            def fetch(lo: int, hi: int, offset: int) -> ListingPage:
                return self.listing_page(lo, hi, offset, state=state_id)

            plan = plan_leaves(lambda lo, hi: fetch(lo, hi, 0), whole.count)
            result.problems.extend(f"{state_name}: {p}" for p in plan.problems)
            leaves = plan.leaves

        rows: list[ListingRow] = []
        for leaf in leaves:
            leaf_result = page_leaf(leaf, fetch)
            result.problems.extend(f"{state_name}: {p}" for p in leaf_result.problems)
            rows.extend(leaf_result.rows)
        return rows

    def process(self, row: ListingRow) -> AuctionSubmission | MappingIssue:
        """Fetch one auction's detail page and map it."""
        detail = self.fetch_detail(row.product_id)
        source_url = canonical_detail_url(row.category, row.sub_category, row.city, row.product_id)
        return map_c1_auction(row, detail, source_url=source_url)

    # BaseScraper contract

    def parse_response(self, response: HttpResponse) -> list[AuctionSubmission]:
        raise NotImplementedError("C1 has no single listing response; use discover() and process()")

    def scrape(self) -> list[AuctionSubmission]:
        auctions: list[AuctionSubmission] = []
        for row in self.discover().rows:
            mapped = self.process(row)
            if isinstance(mapped, MappingIssue):
                self.logger.warning("Skipped event %s: %s", mapped.event_id, mapped.reason)
                continue
            auctions.append(mapped)
        return auctions
