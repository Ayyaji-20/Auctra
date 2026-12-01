# Build BaankNet request headers, payloads, and crawl-scope filters.

from __future__ import annotations

from scrapers.sources.baank_net.config import BaankNetConfig
from scrapers.sources.baank_net.constants import LISTING_PAGE_URL, SITE_ORIGIN
from scrapers.sources.baank_net.urls import source_detail_url
from utils.json_types import JsonValue

# To Make requests Look Like a Real Browser
def listing_headers() -> dict[str, str]:
    return {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/120.0.0.0 Safari/537.36"
        ),
        "Accept": "application/json",
        "Origin": SITE_ORIGIN,
        "Referer": LISTING_PAGE_URL,
    }

# Used when downloading binary files
def cdn_binary_headers() -> dict[str, str]:
    return {
        "User-Agent": listing_headers()["User-Agent"],
        "Accept": "*/*",
        "Referer": LISTING_PAGE_URL,
    }


# When fetching a property's detail page
def detail_headers(property_detail_id: str) -> dict[str, str]:
    return {
        "Accept": "application/json",
        "Origin": SITE_ORIGIN,
        "Referer": source_detail_url(property_detail_id),
    }


def launch_scope_filters(config: BaankNetConfig) -> dict[str, JsonValue]:
    filters: dict[str, JsonValue] = {}
    if config.only_active_auctions:
        filters["isAuctionAvailable"] = True
    if config.city_id is not None:
        filters["cityId"] = config.city_id
    if config.bank_id is not None:
        filters["bankId"] = config.bank_id
    return filters


def persistent_filters(config: BaankNetConfig) -> dict[str, JsonValue]:
    # City/bank filters that identify a crawl.
    filters = launch_scope_filters(config)
    if config.city_name is not None:
        filters["cityName"] = config.city_name
    if config.bank_name is not None:
        filters["bankName"] = config.bank_name
    return filters


def discovery_filters(config: BaankNetConfig) -> dict[str, JsonValue]:
    return persistent_filters(config)


def listing_payload(config: BaankNetConfig, page: int | None = None) -> JsonValue:
    return {
        "search": launch_scope_filters(config),
        "range": {},
        "sort": {"type": "mostrecent", "postedSince": ""},
        "page": config.start_page if page is None else page,
        "limit": config.page_size,
    }


def crawl_scope(config: BaankNetConfig) -> dict[str, JsonValue]:
    # cope identity used to match checkpoints and batches to this config.
    
    scope: dict[str, JsonValue] = {
        "pageSize": config.page_size,
        "startPage": config.start_page,
    }
    if config.max_pages is not None:
        scope["maxPages"] = config.max_pages
    if config.end_page is not None:
        scope["endPage"] = config.end_page
    scope.update(persistent_filters(config))
    return scope


def run_start_scope(config: BaankNetConfig) -> dict[str, JsonValue]:
    scope: dict[str, JsonValue] = {}
    if config.only_active_auctions:
        scope["isAuctionAvailable"] = True
    if config.city_id is not None:
        scope["cityId"] = config.city_id
    if config.city_name is not None:
        scope["city"] = config.city_name
    if config.bank_id is not None:
        scope["bankId"] = config.bank_id
    if config.bank_name is not None:
        scope["bank"] = config.bank_name
    if config.max_pages is not None:
        scope["pageLimit"] = config.max_pages
    if config.end_page is not None:
        scope["endPage"] = config.end_page
    return scope


def describe_crawl_scope(config: BaankNetConfig) -> str:
    filters = discovery_filters(config)
    if not filters:
        return "unfiltered (no city/bank filters)"
    parts: list[str] = []
    for key in ("isAuctionAvailable", "cityId", "cityName", "bankId", "bankName"):
        value = filters.get(key)
        if value is not None:
            parts.append(
                f"{key}={value!r}" if isinstance(value, str) else f"{key}={value}"
            )
    return ", ".join(parts)
