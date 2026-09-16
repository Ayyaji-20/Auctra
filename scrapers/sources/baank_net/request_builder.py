"""Build BaankNet request headers, payloads, and crawl-scope filters."""

from __future__ import annotations

from scrapers.sources.baank_net.config import BaankNetConfig
from scrapers.sources.baank_net.constants import (
    LISTING_PAGE_URL,
    SITE_ORIGIN,
    SOURCE_DETAIL_URL,
)
from utils.json_types import JsonValue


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


def cdn_binary_headers() -> dict[str, str]:
    return {
        "User-Agent": listing_headers()["User-Agent"],
        "Accept": "*/*",
        "Referer": LISTING_PAGE_URL,
    }


def detail_headers(property_detail_id: str) -> dict[str, str]:
    return {
        "Accept": "application/json",
        "Origin": SITE_ORIGIN,
        "Referer": SOURCE_DETAIL_URL.format(property_detail_id=property_detail_id),
    }


def launch_filters_active(config: BaankNetConfig) -> bool:
    return config.city_id is not None and config.bank_id is not None


def launch_scope_filters(config: BaankNetConfig) -> dict[str, JsonValue]:
    if not launch_filters_active(config):
        return {}
    return {"cityId": config.city_id, "bankId": config.bank_id}


def persistent_filters(config: BaankNetConfig) -> dict[str, JsonValue]:
    """City/bank filters that identify a crawl."""
    if not launch_filters_active(config):
        return {}
    filters: dict[str, JsonValue] = {
        "cityId": config.city_id,
        "bankId": config.bank_id,
    }
    if config.city_name is not None:
        filters["cityName"] = config.city_name
    if config.bank_name is not None:
        filters["bankName"] = config.bank_name
    return filters


def discovery_filters(config: BaankNetConfig) -> dict[str, JsonValue]:
    filters = launch_scope_filters(config)
    persistent = persistent_filters(config)
    if "cityName" in persistent:
        filters["cityName"] = persistent["cityName"]
    if "bankName" in persistent:
        filters["bankName"] = persistent["bankName"]
    return filters


def listing_payload(config: BaankNetConfig, page: int | None = None) -> JsonValue:
    return {
        "search": launch_scope_filters(config),
        "range": {},
        "sort": {"type": "mostrecent", "postedSince": ""},
        "page": config.start_page if page is None else page,
        "limit": config.page_size,
    }


def crawl_scope(config: BaankNetConfig) -> dict[str, JsonValue]:
    """Scope identity used to match checkpoints and batches to this config."""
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
    if launch_filters_active(config):
        if config.city_name is not None:
            scope["city"] = config.city_name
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
    for key in ("cityId", "cityName", "bankId", "bankName"):
        value = filters.get(key)
        if value is not None:
            parts.append(
                f"{key}={value!r}" if isinstance(value, str) else f"{key}={value}"
            )
    return ", ".join(parts)
