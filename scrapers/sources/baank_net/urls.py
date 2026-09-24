from __future__ import annotations

import hashlib

from scrapers.sources.baank_net.constants import SITE_ORIGIN


def baanknet_detail_path(property_detail_id: str | int) -> str:
    return f"/property-detail/{property_detail_id}"


def baanknet_detail_url_hash(property_detail_id: str | int) -> str:
    path = baanknet_detail_path(property_detail_id)
    return hashlib.sha1(path.encode("utf-8")).hexdigest()


def source_detail_url(property_detail_id: str | int) -> str:
    """Public listing URL — BaankNet appends a SHA-1 of the path segment."""
    detail_id = str(property_detail_id)
    return (
        f"{SITE_ORIGIN}{baanknet_detail_path(detail_id)}/"
        f"{baanknet_detail_url_hash(detail_id)}"
    )
