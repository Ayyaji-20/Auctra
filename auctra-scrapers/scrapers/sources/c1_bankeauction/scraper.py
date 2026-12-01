from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import ClassVar
from urllib.parse import urlencode, urlsplit

from config.settings import Settings
from models.auction import AuctionSubmission
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.c1_bankeauction.checkpoint import DISCOVERING, C1Checkpoint
from scrapers.sources.c1_bankeauction.config import C1Config, load_c1_config
from scrapers.sources.c1_bankeauction.constants import (
    LISTING_PATH,
    SITE_ORIGIN,
    SOURCE_NAME,
)
from scrapers.sources.c1_bankeauction.detail import DetailPage, parse_detail_page
from scrapers.sources.c1_bankeauction.discovery import Discovery, discovery_problems
from scrapers.sources.c1_bankeauction.documents import (
    MAX_ZIP_BYTES,
    NoticeBundle,
    NoticeError,
    NoticeUnavailable,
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
from scrapers.sources.c1_bankeauction.urls import canonical_detail_url
from utils.binary_http import OversizedAssetError, download_bytes
from utils.http_client import HttpError

USER_AGENT = "auctra-scrapers/c1-bankeauction"
RETRYABLE_NOTICE_STATUSES = frozenset({408, 425, 429, 500, 502, 503, 504})


@dataclass
class DiscoveryResult:
    total: int
    rows: list[ListingRow]
    problems: list[str] = field(default_factory=list)
    state_total: int = 0
    capped: bool = False

    @property
    def is_complete(self) -> bool:
        return not self.problems and not self.capped


class C1Scraper(BaseScraper):
    """C1 Bankeauctions: discover() finds every live auction; process() maps one."""

    scraper_name: ClassVar[str] = SOURCE_NAME
    endpoint: ClassVar[str] = SITE_ORIGIN
    requires_api_key: ClassVar[bool] = False

    def __init__(self, settings: Settings, *, source_config: C1Config | None = None) -> None:
        self.source_config = source_config or load_c1_config(settings)
        super().__init__(settings)
        self.download = download_bytes  # swapped out in tests

    def build_headers(self) -> dict[str, str]:
        return {"User-Agent": USER_AGENT, "Accept": "*/*"}

    def resolve_request_delay_seconds(self, settings: Settings) -> float:
        return self.source_config.listing_request_delay_seconds

    def resolve_detail_delay_seconds(self, settings: Settings) -> float:
        return self.source_config.detail_request_delay_seconds

    def resolve_request_jitter(self, settings: Settings) -> tuple[float, float]:
        return self.source_config.jitter_min_seconds, self.source_config.jitter_max_seconds

    # Listing

    def _listing(self, query: dict[str, str], offset: int) -> ListingPage:
        path = f"{LISTING_PATH}?{urlencode(query)}"
        response = self.fetch(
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

    def fetch_detail(self, detail_url: str) -> DetailPage:
        # /property/detail/<id> answers 500 since Nov 2026; the canonical page still works.
        response = self.fetch(urlsplit(detail_url).path, pace="detail")
        return parse_detail_page(response.text)

    # NIT sale notice

    def fetch_notice(self, zip_url: str, referer_url: str) -> NoticeBundle:
        """Download one NIT zip and return the PDFs inside.

        The site serves these only with the auction's detail page as Referer, the way a
        browser click does.
        """
        self.rate_limiter.wait(pace="detail", should_stop=self.rate_limit_should_stop)
        self.logger.info("Fetching NIT: %s", zip_url)
        try:
            data = self.download(
                zip_url,
                headers={"User-Agent": USER_AGENT, "Referer": referer_url},
                timeout=self.settings.http_timeout,
                max_bytes=MAX_ZIP_BYTES,
            )
        except HttpError as exc:
            transient = exc.status_code is None or exc.status_code in RETRYABLE_NOTICE_STATUSES
            raise NoticeUnavailable(
                f"NIT download failed for {zip_url}: {exc}", transient=transient
            ) from exc
        except OversizedAssetError as exc:
            raise NoticeUnavailable(f"NIT download failed for {zip_url}: {exc}", transient=False) from exc
        try:
            return extract_notice_pdfs(data)
        except NoticeError as exc:
            raise NoticeUnavailable(f"NIT {zip_url} unusable: {exc}", transient=False) from exc

    def state_page(self, state_id: str, offset: int) -> ListingPage:
        return self._listing(unfiltered_query(state_id), offset)

    def discover(self, *, limit: int | None = None, mode: str = "INVENTORY") -> DiscoveryResult:
        """Every live auction row in one go (the one-shot run), each carrying its state."""
        limit = limit or self.source_config.max_listings
        now = datetime.now(timezone.utc).isoformat()
        checkpoint = C1Checkpoint(
            client_run_id="in-memory", mode=mode, status=DISCOVERING, started_at=now, updated_at=now
        )
        rows: list[ListingRow] = []

        def record(new_rows: list[ListingRow], state_name: str) -> None:
            added = checkpoint.add_rows(new_rows, state_name)
            rows.extend(replace(row, state=state_name) for row in added)

        Discovery(
            site=self,
            checkpoint=checkpoint,
            record=record,
            save=lambda: None,
            should_stop=lambda: False,
            logger=self.logger,
            limit=limit,
        ).run()
        problems = discovery_problems(checkpoint)
        if checkpoint.capped:
            problems.append(f"stopped at the {limit}-listing cap")
        return DiscoveryResult(
            total=checkpoint.live_total_at_start or 0,
            rows=rows,
            problems=problems,
            state_total=checkpoint.state_total,
            capped=checkpoint.capped,
        )

    def process(self, row: ListingRow) -> AuctionSubmission | MappingIssue:
        """Fetch one auction's detail page and map it."""
        source_url = canonical_detail_url(row.category, row.sub_category, row.city, row.product_id)
        detail = self.fetch_detail(source_url)
        return map_c1_auction(row, detail, source_url=source_url)
