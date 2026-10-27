from __future__ import annotations

import json
from dataclasses import dataclass, field

from scrapers.sources.c1_bankeauction.constants import ALL_BANKS, PAGE_SIZE
from utils.json_types import JsonValue


class ListingFormatError(ValueError):
    """The listing response is not the DataTables shape we expect."""


# sColumns name -> ListingRow attribute
COLUMNS = {
    "a.id": "event_id",
    "a.productID": "product_id",
    "b.name": "bank_name",
    "pro.product_description": "description",
    "city_name": "city",
    "bid_last_date": "bid_last_date",
    "a.reserve_price": "reserve_price",
    "a.emd_amt": "emd_amount",
    "UPPER(a.event_type)": "event_type",
    "drt_name": "drt_name",
    "cat_name": "category",
    "scat_name": "sub_category",
}


@dataclass(frozen=True)
class ListingRow:
    event_id: str
    product_id: str
    bank_name: str | None = None
    description: str | None = None
    city: str | None = None
    bid_last_date: str | None = None
    reserve_price: str | None = None
    emd_amount: str | None = None
    event_type: str | None = None
    drt_name: str | None = None
    category: str | None = None
    sub_category: str | None = None
    # Not in the list JSON: discovery sets it from the state filter the row was found under.
    state: str | None = None


@dataclass
class ListingPage:
    count: int
    rows: list[ListingRow] = field(default_factory=list)
    malformed_count: int = 0

    @property
    def event_ids(self) -> frozenset[str]:
        return frozenset(row.event_id for row in self.rows)


def format_rupees(paise: int) -> str:
    return f"{paise // 100}.{paise % 100:02d}"


def listing_query(lo_paise: int, hi_paise: int, state: str = "null") -> dict[str, str]:
    """Query-string filters for one price range (both bounds inclusive) and state ID."""
    return {
        "reservePriceMinRange": format_rupees(lo_paise),
        "reservePriceMaxRange": format_rupees(hi_paise),
        "state": state,
        "propertytype": "null",
        "property_sub_type": "null",
        "tmpAct": "0",
        "search_input": "",
        "city_name": "",
        "bank_id": ALL_BANKS,
        "budget_search": "Budget",
    }


def unfiltered_query(state: str = "null") -> dict[str, str]:
    """No price filter: min 0 and an *empty* max. Also counts auctions with no reserve price."""
    query = listing_query(0, 0, state)
    query["reservePriceMaxRange"] = ""
    return query


def listing_form(offset: int) -> dict[str, str]:
    return {
        "sEcho": "1",
        "iColumns": "15",
        "iDisplayStart": str(offset),
        "iDisplayLength": str(PAGE_SIZE),
    }


def _text(value: JsonValue) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def parse_listing_response(body: JsonValue | str) -> ListingPage:
    # The server labels this JSON as text/html, so accept a raw string too.
    if isinstance(body, str):
        try:
            body = json.loads(body)
        except json.JSONDecodeError as exc:
            raise ListingFormatError("listing body is not JSON") from exc
    if not isinstance(body, dict):
        raise ListingFormatError("listing body is not a JSON object")

    columns = body.get("sColumns")
    data = body.get("aaData")
    if not isinstance(columns, str) or not isinstance(data, list):
        raise ListingFormatError("listing body has no sColumns/aaData")

    names = [name.strip() for name in columns.split(",")]
    missing = [name for name in COLUMNS if name not in names]
    if missing:
        raise ListingFormatError(f"listing columns missing: {', '.join(missing)}")

    try:
        count = int(body.get("iTotalDisplayRecords"))  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise ListingFormatError("listing body has no usable iTotalDisplayRecords") from exc

    rows: list[ListingRow] = []
    malformed = 0
    for raw in data:
        if not isinstance(raw, list) or len(raw) != len(names):
            malformed += 1
            continue
        by_name = dict(zip(names, raw))
        values = {attr: _text(by_name.get(name)) for name, attr in COLUMNS.items()}
        if not values["event_id"] or not values["product_id"]:
            malformed += 1
            continue
        rows.append(ListingRow(**values))  # type: ignore[arg-type]
    return ListingPage(count=count, rows=rows, malformed_count=malformed)
