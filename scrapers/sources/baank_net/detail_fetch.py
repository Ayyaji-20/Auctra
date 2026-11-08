"""Fetch optional BaankNet detail JSON; missing data returns None."""

from __future__ import annotations

import logging
from collections.abc import Callable

from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import request_builder
from scrapers.sources.baank_net.constants import AUCTION_DETAIL_PATH, DETAIL_PATH, PROPERTY_DETAIL_PATH
from scrapers.sources.baank_net.detail_enrichment import detail_record
from utils.http_client import HttpError, HttpResponse
from utils.json_types import JsonValue

FetchFn = Callable[..., HttpResponse]


def fetch_detail_record(
    fetch: FetchFn,
    property_detail_id: str,
    *,
    logger: logging.Logger,
) -> dict[str, JsonValue] | None:
    return _fetch_json_record(
        fetch,
        DETAIL_PATH.format(property_detail_id=property_detail_id),
        property_detail_id=property_detail_id,
        label="detail",
        parse=detail_record,
        logger=logger,
    )


def fetch_property_detail_record(
    fetch: FetchFn,
    property_detail_id: str,
    *,
    logger: logging.Logger,
) -> dict[str, JsonValue] | None:
    return _fetch_json_record(
        fetch,
        PROPERTY_DETAIL_PATH.format(property_detail_id=property_detail_id),
        property_detail_id=property_detail_id,
        label="property detail",
        parse=detail_record,
        logger=logger,
    )


def fetch_auction_detail_record(
    fetch: FetchFn,
    auction_id: str,
    *,
    property_detail_id: str,
    logger: logging.Logger,
) -> dict[str, JsonValue] | None:
    return _fetch_json_record(
        fetch,
        AUCTION_DETAIL_PATH.format(auction_id=auction_id),
        property_detail_id=property_detail_id,
        label="auction detail",
        parse=detail_record,
        logger=logger,
    )


def _fetch_json_record(
    fetch: FetchFn,
    path: str,
    *,
    property_detail_id: str,
    label: str,
    parse: Callable[[JsonValue], dict[str, JsonValue]],
    logger: logging.Logger,
) -> dict[str, JsonValue] | None:
    try:
        response = fetch(
            path,
            method="GET",
            pace="detail",
            headers=request_builder.detail_headers(property_detail_id),
        )
    except ScrapeError as exc:
        cause = getattr(exc, "__cause__", None)
        if isinstance(cause, HttpError) and cause.status_code == 404:
            logger.warning(
                "Optional BaankNet %s not found (HTTP 404) for %s",
                label,
                property_detail_id,
            )
            return None
        raise

    return parse(response.body)
