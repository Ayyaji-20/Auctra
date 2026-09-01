# Change hashes v1

- **Issue:** #14
- **Hash version:** `1` (see `ingestion/v1/constants.py`)
- **Implementation:** [`ingestion/v1/hashes.py`](../ingestion/v1/hashes.py)
- **Wiki:** [Identity, Deduplication and Change Detection](https://gitlab.com/auctra/auctra-scrapers/-/wikis/Identity-Deduplication-and-Change-Detection)
- **Source contract:** [BAANKNET_SOURCE_CONTRACT.md](BAANKNET_SOURCE_CONTRACT.md) §8

Change hashes answer: **did meaningful source data change?** They are separate from listing identity ([`identity.py`](../ingestion/v1/identity.py)).

## Wire emission

Every serialized record includes:

```json
"hashes": {
  "listingHash": "<64-char hex>",
  "auctionHash": "<64-char hex>",
  "hashVersion": "1"
}
```

Both digests are SHA-256 over a canonical JSON object (`sort_keys=True`, compact separators). Values are normalized before hashing (see below).

## listingHash — property / listing data

| Field | Source (internal model) |
| ----- | ----------------------- |
| `title` | `property.title` |
| `description` | `property.description` |
| `propertyType` | `property.property_type` |
| `line1`, `city`, `state`, `postalCode` | `property.address.*` |
| `area` | `{area_value}:{area_unit}` when both present, else `""` |
| `possessionStatus` | `property.occupancy_status` |
| `externalPropertyId` | `external_property_id` |
| `imageIds` | Stable image ids, sorted (e.g. `{propertyDetailId}:{fileId}`) |

**Excluded:** reserve price, EMD, auction dates, `auctionId`, search metadata, cookies, signed URLs, page number.

## auctionHash — auction event data

| Field | Source (internal model) |
| ----- | ----------------------- |
| `auctionId` | `source_auction_id` (raw BAANKNET `auctionId`) |
| `auctionStatus` | `source_auction_status` (raw source code, e.g. `"1"`) |
| `isAuctionAvailable` | `is_auction_available` (`"true"` / `"false"` / `""`) |
| `reservePrice` | `reserve_price` |
| `emdAmount` | `emd_amount` |
| `emdDeadlineAt` | `emd_deadline_at` |
| `auctionStartAt` | `auction_start_at` |
| `auctionEndAt` | `auction_end_at` |
| `inspectionAt` | `inspection_at` |
| `bankName` | `bank_name` |
| `bankBranch` | `bank_branch` |

**Excluded:** listing/property fields, transient request metadata.

Raw source auction codes are hashed as-is. Wire `auction.status` enum mapping is a separate product decision (BAANKNET contract §13 Q2).

## Normalization rules (`hashVersion` 1)

| Type | Rule |
| ---- | ---- |
| Absent / null | Empty string `""` |
| Text | Trim and collapse internal whitespace ([`normalize.py`](../ingestion/v1/normalize.py)) |
| Timestamp | UTC, second precision: `YYYY-MM-DDTHH:MM:SSZ`; sub-second jitter ignored |
| Date | `YYYY-MM-DD` |
| Number | Two decimal places, half-up — same as wire money/area |
| Boolean | `"true"` or `"false"` |
| Image list | Sorted before hashing |

Hashes must use the same money rounding as the wire serializer or a digest would describe values the API never received.

## Version bumps

Bump `hashVersion` in `constants.py` when you:

- add or remove a hashed field,
- change field order or normalization rules, or
- change which model field maps to a hash input.

Do **not** bump for bug fixes that restore documented v1 behavior before any production data exists.

## Outcomes

| Identity | Hash | Meaning |
| -------- | ---- | ------- |
| Same | Same | Unchanged observation |
| Same | Different | Existing listing/auction data changed |
| New | Any | Newly observed listing |

Listing identity (`recordKey`) must remain stable when only auction fields change, and vice versa for property-only changes.

## Tests

Pinned digests and behavior vectors: [`tests/ingestion/v1/test_hashes.py`](../tests/ingestion/v1/test_hashes.py).
