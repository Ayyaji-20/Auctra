from __future__ import annotations

from decimal import Decimal, InvalidOperation

from models.auction import AuctionSubmission
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.mapping.fields import (
    optional_id,
    pick_datetime,
    pick_str,
)
from utils.json_types import JsonValue

# Finds and returns the unique auction event ID
def auction_id_for_property(
    listing: dict[str, JsonValue], property_detail: dict[str, JsonValue] | None
) -> str | None:
    if property_detail is not None:
        if property_detail.get("isAuctionAvailable") is False:
            return None
        if "auction" in property_detail and property_detail["auction"] is None:
            return None
        nested = property_detail.get("auction")
        nested_id = optional_id(nested.get("auctionId")) if isinstance(nested, dict) else None
        direct_id = optional_id(property_detail.get("auctionId"))
        if nested_id and direct_id and nested_id != direct_id:
            raise ScrapeError("Conflicting BaankNet auction identities in property detail")
        if nested_id or direct_id:
            return nested_id or direct_id
    if listing.get("isAuctionAvailable") is False:
        return None
    return optional_id(listing.get("auctionId"))


# A safety security check before processing.
def validate_auction_identity(
    detail: dict[str, JsonValue], *, auction_id: str, property_detail_id: str
) -> None:
    if (
        optional_id(detail.get("auctionId")) != auction_id
        or optional_id(detail.get("propertyDetailId")) != property_detail_id
    ):
        raise ScrapeError("BaankNet auction detail does not match the requested property/event")


# Safely parses financial money fields (Reserve Price, EMD deposit, bid increments).
def nonnegative_decimal(value: JsonValue) -> Decimal | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise ScrapeError("Invalid BaankNet auction numeric value")
    try:
        parsed = Decimal(str(value))
    except InvalidOperation as exc:
        raise ScrapeError("Invalid BaankNet auction numeric value") from exc
    if not parsed.is_finite() or parsed < 0 or parsed >= Decimal("10000000000000000"):
        raise ScrapeError("BaankNet auction numeric value is outside supported bounds")
    return parsed

# Parses auction auto-extension timers.
def minutes(value: JsonValue) -> int | None:
    parsed = nonnegative_decimal(value)
    if parsed is None:
        return None
    if parsed != parsed.to_integral_value() or parsed > 2147483647:
        raise ScrapeError("BaankNet extension minutes must be a non-negative integer")
    return int(parsed)

# The main worker function that populates the Auctra AuctionSubmission object with all the rich data fetched from BaankNet
def enrich_auction(auction: AuctionSubmission, detail: dict[str, JsonValue]) -> None:
    auction.source_auction_id = optional_id(detail.get("auctionId"))
    auction.is_auction_available = True
    sources = (detail,)
    dates = {
        "auction_start_at": ("auctionFrom", "auctionStartTime", "auctionStartsAt"),
        "emd_starts_at": ("emdStart", "emdStartTime", "emdStartsAt"),
        "emd_deadline_at": ("emdEnd", "emdEndTime", "emdDeadlineAt"),
        "inspection_at": ("inspectionStart", "inspectionAt"),
        "inspection_ends_at": ("inspectionEnd", "inspectionEndsAt"),
    }
    for attribute, keys in dates.items():
        if any(key in detail for key in keys):
            value = pick_datetime(sources, *keys)
            if value is None and any(detail.get(key) not in (None, "") for key in keys):
                raise ScrapeError(f"Invalid BaankNet auction date: {keys[0]}")
            setattr(auction, attribute, value)
    end = pick_datetime(sources, "auctionTo", "auctionEndTime", "auctionEndsAt")
    extended = pick_datetime(sources, "auctionExtendedTo")
    if any(key in detail for key in ("auctionTo", "auctionExtendedTo", "auctionEndTime", "auctionEndsAt")):
        for key in ("auctionTo", "auctionExtendedTo", "auctionEndTime", "auctionEndsAt"):
            if detail.get(key) not in (None, "") and pick_datetime(sources, key) is None:
                raise ScrapeError(f"Invalid BaankNet auction date: {key}")
        auction.auction_end_at = extended if extended and (end is None or extended >= end) else end
    for attribute, keys in {
        "reserve_price": ("reservePrice",),
        "emd_amount": ("emd", "emdAmount"),
        "increment_price": ("incrementPrice",),
        "increment_price_during_extension": ("incrementPriceExtension",),
    }.items():
        key = next((key for key in keys if key in detail), None)
        if key is not None:
            setattr(auction, attribute, nonnegative_decimal(detail[key]))
    for attribute, key in (
        ("extension_trigger_window_minutes", "extendTime"),
        ("extension_duration_minutes", "extendBy"),
    ):
        setattr(auction, attribute, minutes(detail.get(key)))
    for attribute, keys in {
        "general_officer_name": ("checkerName",),
        "general_officer_designation": ("checkerDesignation",),
        "bank_name": ("propertyBankName", "bankName"),
        "bank_branch": ("auctionBranch", "propertyBranchName", "branch"),
        "bank_address": ("inspectionBranch", "bankAddress", "branchAddress"),
        "contact_name": ("inspectionName", "contactName"),
        "contact_phone": ("inspectionMobileNo", "contactPhone"),
        "legal_action": ("typeOfAction", "legalAction"),
    }.items():
        if any(key in detail for key in keys):
            setattr(auction, attribute, pick_str(sources, *keys))
