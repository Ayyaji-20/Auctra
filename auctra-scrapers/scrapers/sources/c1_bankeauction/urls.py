from __future__ import annotations

import re
from urllib.parse import urljoin

from scrapers.sources.c1_bankeauction.constants import SITE_ORIGIN


def _slug(value: str | None) -> str:
    # Same as the site's own link builder: spaces to dashes, lower case, nothing else.
    return (value or "").replace(" ", "-").lower()


def canonical_detail_url(
    category: str | None,
    sub_category: str | None,
    city: str | None,
    product_id: str,
) -> str:
    """The page's own rel=canonical link, e.g. /immovable-commerical-bhavnagar-240756."""
    city_slug = re.sub(r"[()]", "", _slug(city))
    return f"{SITE_ORIGIN}/{_slug(category)}-{_slug(sub_category)}-{city_slug}-{product_id}"


def absolute_url(href: str) -> str:
    return urljoin(SITE_ORIGIN + "/", href)
