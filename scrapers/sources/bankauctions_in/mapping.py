from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import PurePosixPath
from urllib.parse import urlsplit

from models.auction import Address, AuctionSubmission, DocumentRef, PropertySubmission
from scrapers.sources.bankauctions_in.constants import SOURCE_NAME
from utils.asset_mime import PHOTO_MIME_BY_SUFFIX, filename_from_url, infer_document_mime
from utils.indian_states import INDIAN_STATE_MAP, map_indian_state

_IST = timezone(timedelta(hours=5, minutes=30))
_EMPTY = {"", "---", "-", "na", "n/a"}
_FILES = (
    ("Download English Sale Notice", "NOTICE", "notice"),
    ("Download Bid Form", "DOCUMENT", "bid-form"),
    ("Download Terms & Conditions", "DOCUMENT", "terms"),
    ("Download Terms &amp; Conditions", "DOCUMENT", "terms"),
)


def _clean(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    if text.lower() in _EMPTY:
        return None
    return text


def _clip(value: str | None, limit: int) -> str | None:
    if value is None:
        return None
    return value[:limit]


def _amount(value: object) -> Decimal | None:
    text = _clean(value)
    if text is None:
        return None
    digits = re.sub(r"[^\d.]", "", text)
    if not re.fullmatch(r"\d+(?:\.\d+)?", digits):
        return None
    return Decimal(digits)


def _when(value: object) -> datetime | None:
    # The page prints auction times in India time, for example 02-12-2026 10:30:00 am.
    text = _clean(value)
    if text is None:
        return None
    match = re.fullmatch(
        r"(\d{2})-(\d{2})-(\d{4})(?:\s+(\d{1,2}):(\d{2}):(\d{2}))?(?:\s*(am|pm))?",
        text,
        flags=re.IGNORECASE,
    )
    if match is None:
        return None
    day, month, year, hour, minute, second, ampm = match.groups()
    hour_n = int(hour or 0)
    if ampm:
        hour_n %= 12
        if ampm.lower() == "pm":
            hour_n += 12
    return datetime(
        int(year), int(month), int(day), hour_n, int(minute or 0), int(second or 0), tzinfo=_IST
    )


def _phone(value: object) -> str | None:
    text = value if isinstance(value, str) else ""
    match = re.search(r"(?<!\d)(\d{10})(?!\d)", text)
    return match.group(1) if match else None


def _contact_name(value: object) -> str | None:
    text = _clean(value)
    if text is None:
        return None
    head = re.sub(r"(?i)^contact\s+(the\s+)?", "", text.split(":", 1)[0]).strip(" .,-")
    return _clip(head or None, 500)


def _place(value: object) -> tuple[str | None, str | None]:
    text = _clean(value)
    if text is None:
        return None, None
    parts = [part.strip() for part in re.split(r"[,/]", text) if part.strip()]
    if len(parts) >= 2 and parts[-1].lower() in INDIAN_STATE_MAP:
        return _clip(", ".join(parts[:-1]), 500), map_indian_state(parts[-1])
    if text.lower() in INDIAN_STATE_MAP:
        return None, map_indian_state(text)
    return _clip(text, 500), None


def _property_type(value: str) -> str:
    text = value.lower()
    if "apartment" in text or "flat" in text:
        return "RESIDENTIAL_APARTMENT"
    if "house" in text or "residential" in text or "villa" in text:
        return "RESIDENTIAL_HOUSE"
    if "agricult" in text or "farm" in text:
        return "AGRICULTURAL"
    if any(word in text for word in ("industrial", "plant", "machinery", "factory")):
        return "INDUSTRIAL"
    if any(word in text for word in ("commercial", "shop", "office")):
        return "COMMERCIAL"
    if "land" in text or "plot" in text or "site" in text:
        return "LAND_PLOT"
    return "OTHER"


def _asset_class(value: str) -> str:
    text = value.lower()
    if "machin" in text and "land" not in text and "building" not in text:
        return "MACHINERY"
    return "PROPERTY"


def _mime(filename: str) -> str:
    suffix = PurePosixPath(filename).suffix.lower()
    if suffix in PHOTO_MIME_BY_SUFFIX:
        return PHOTO_MIME_BY_SUFFIX[suffix]
    return infer_document_mime(filename)


def _documents(listing_id: str, links: dict) -> list[DocumentRef]:
    documents: list[DocumentRef] = []
    seen: set[str] = set()
    for label, document_type, slug in _FILES:
        hrefs = links.get(label)
        if not isinstance(hrefs, list):
            continue
        for href in hrefs:
            if not isinstance(href, str) or urlsplit(href).scheme not in {"http", "https"}:
                continue
            if href in seen:
                continue
            seen.add(href)
            filename = filename_from_url(href, fallback=f"{slug}.pdf")
            documents.append(
                DocumentRef(
                    document_type=document_type,
                    source_url=href,
                    source_document_id=href,
                    original_filename=filename,
                    storage_filename=f"{listing_id}-{slug}-{filename}"[:500],
                    mime_type=_mime(filename),
                )
            )
    return documents


def map_view(page: dict) -> AuctionSubmission:
    # One saved View page becomes one auction record. The three download links are the files.
    fields = page.get("fields") if isinstance(page.get("fields"), dict) else {}
    links = page.get("links") if isinstance(page.get("links"), dict) else {}
    listing_id = str(page.get("listing_id") or _clean(fields.get("Listing ID")) or "")
    property_type = _clean(fields.get("Property Type")) or ""
    schedule = _clean(fields.get("Schedule of Property"))
    details = _clean(fields.get("Property Details"))
    city, state = _place(fields.get("City/State"))
    url = page.get("url") if isinstance(page.get("url"), str) else None
    return AuctionSubmission(
        source_name=SOURCE_NAME,
        external_id=listing_id,
        external_property_id=listing_id or None,
        source_url=url,
        bank_name=_clip(_clean(fields.get("Institution")), 500),
        bank_branch=_clip(_clean(fields.get("Institution Branch")), 500),
        legal_action=_clip(_clean(fields.get("Listing Type")), 500),
        reserve_price=_amount(fields.get("Reserve Price")),
        emd_amount=_amount(fields.get("EMD")),
        increment_price=_amount(fields.get("Minimum Increment")),
        auction_start_at=_when(fields.get("Start Date and Time of Auction")),
        auction_end_at=_when(fields.get("End Date and Time of Auction")),
        emd_deadline_at=_when(fields.get("Application Submission Deadline")),
        contact_name=_contact_name(fields.get("Contact Details")),
        contact_phone=_phone(fields.get("Contact Details")),
        possession_status=_clip(_clean(fields.get("Possession Status")), 500),
        asset_class=_asset_class(property_type),
        documents=_documents(listing_id or "listing", links),
        property=PropertySubmission(
            address=Address(line1=schedule or details, city=city, state=state),
            property_type=_property_type(property_type),
            title=details,
            description=schedule or details,
            borrower_name=_clip(_clean(fields.get("Borrower Name")), 500),
        ),
    )
