"""Fetch optional BaankNet detail JSON; missing data returns None."""

from __future__ import annotations

import logging
from collections.abc import Callable

from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import request_builder
from scrapers.sources.baank_net.constants import DETAIL_PATH, PROPERTY_DETAIL_PATH
from scrapers.sources.baank_net.detail_enrichment import detail_record
from utils.http_client import HttpResponse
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


def _fetch_json_record(
    fetch: FetchFn,
    path: str,
    *,
    property_detail_id: str,
    label: str,
    parse: Callable[[JsonValue], dict[str, JsonValue] | None],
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
        logger.warning(
            "Optional BaankNet %s fetch failed for %s: %s",
            label,
            property_detail_id,
            exc,
        )
        return None

    record = parse(response.body)
    if record is None:
        logger.warning(
            "Optional BaankNet %s for %s missing data object",
            label,
            property_detail_id,
        )
    return record
