# Change hashes v1

- **Issue:** #14
- **Hash version:** `1` (see `ingestion/v1/constants.py`; recipe expanded pre-prod to include enrichment and documents)
- **Implementation:** [`ingestion/v1/hashes.py`](../ingestion/v1/hashes.py)
- **Wiki:** [Identity, Deduplication and Change Detection](https://gitlab.com/auctra/auctra-scrapers/-/wikis/Identity-Deduplication-and-Change-Detection)
- **Source contract:** [BAANKNET_SOURCE_CONTRACT.md](BAANKNET_SOURCE_CONTRACT.md) §8

Change hashes answer: **did meaningful source data change?** They are separate from listing identity ([`identity.py`](../ingestion/v1/identity.py)).

Auction enrichment adds optional loan availability to `listingHash` and general-officer,
bid-increment and extension-rule fields to `auctionHash`. Unknown new fields are omitted from
the projection. Documents with explicit auction references affect `auctionHash`; property and
legacy unscoped documents affect `listingHash`. Shared files can affect both subjects while
using one stored asset. See [auction enrichment](AUCTION_ENRICHMENT.md).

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
| `subType` | `property.sub_type` |
| `line1`, `locality`, `district`, `city`, `state`, `postalCode` | `property.address.*` |
| `area` | `{area_value}:{area_unit}` when both present, else `""` |
| `builtUpArea` | `{value}:{unit}` when `property.built_up_area` is present, else `""` |
| `carpetArea` | `{value}:{unit}` when `property.carpet_area` is present, else `""` |
| `possessionStatus` | `property.occupancy_status` |
| `externalPropertyId` | `external_property_id` |
| `imageIds` | Stable image ids, sorted (e.g. `{propertyDetailId}:{fileId}`) |
| `ownershipType`, `ownershipOfProperty`, `titleDeedType` | `property.ownership_type`, `property.ownership_of_property`, `property.title_deed_type` |
| `ownerName`, `borrowerName`, `borrowerAddress`, `guarantorName`, `guarantorAddress` | party fields on `property` |
| `latitude`, `longitude`, `nearestLandmark` | geo / landmark on `property` |
| `isCorner`, `facing`, `furnishing`, `floor`, `totalFloors`, `unitsOnFloor`, `rooms`, `bathrooms`, `carParking` | unit detail on `property` |
| `amenities` | sorted normalized `property.amenities` |
| `projectName`, `developerName`, `ageOfConstruction`, `waterAvailability`, `electricityStatus`, `highlights` | enrichment on `property` |
| `pricePerSqFeet` | `{value}:{currency}` when `property.price_per_sq_feet` is present, else `""` |
| `indicativeMarketValue` | `{value}:{currency}` when `auction.indicative_market_value` is present, else `""` |
| `symbolicPossessionOn`, `physicalPossessionOn` | possession dates on `property` |
| `assetClass` | `auction.asset_class` |
| `documents` | sorted fingerprints `{documentType}:{checksumSha256}` or `{documentType}:id:{sourceDocumentId}` or `{documentType}:url:{sourceUrl}` |

**Excluded:** reserve price, EMD, auction dates, `auctionId`, search metadata, cookies, signed URLs, page number, `observedAt`, contact fields (hashed on `auctionHash`).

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
| `inspectionEndsAt` | `inspection_ends_at` |
| `emdStartsAt` | `emd_starts_at` |
| `bankName` | `bank_name` |
| `bankBranch` | `bank_branch` |
| `bankAddress` | `bank_address` |
| `branchIfsc` | `branch_ifsc` |
| `legalAction` | `legal_action` |
| `contactName`, `contactPhone` | `contact_name`, `contact_phone` |

**Excluded:** listing/property fields, transient request metadata, `contactEmail`.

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

The API compares `listingHash` to stored `identityHash` and `auctionHash` to stored `contentHash`; it does not recompute the projection. `hashVersion` is informational; the API does not branch on it.

Adding or changing hashed fields changes the digest. The first ingest after a recipe change looks like every existing listing changed. That is expected — run a small targeted crawl first, then inventory once review volume looks right.

## Outcomes

| Identity | Hash | Meaning |
| -------- | ---- | ------- |
| Same | Same | Unchanged observation |
| Same | Different | Existing listing/auction data changed |
| New | Any | Newly observed listing |

Listing identity (`recordKey`) must remain stable when only auction fields change, and vice versa for property-only changes.

## Tests

Pinned digests and behavior vectors: [`tests/ingestion/v1/test_hashes.py`](../tests/ingestion/v1/test_hashes.py).

## Local backend contract verification

The local `auctra-api/contracts/ingestion/v1` schemas accept these optional,
nullable fields. The scraper omits them when evidence is absent.

| Wire location | Scraper representation and meaning |
| --- | --- |
| `property.ownershipOfProperty` | Text, maximum 500 characters; source ownership description |
| `property.pricePerSqFeet` | Money object: decimal-string `amount` in `currency` per square foot |
| `auction.indicativeMarketValue` | Money object: decimal-string total `amount` in `currency` |

Both money fields carry `auction.currency` (normally INR), without conversion.
The local backend also accepts scalar numeric/decimal-string money values; the
scraper uses objects to make currency explicit. These three fields remain in
the listing hash projection, including currency for the money values. Existing
hash behavior tests verify changes, rounding, and currency sensitivity.

The manifest's original checksum covers fixtures only. `manifest.pin.json`
therefore also pins canonical schema checksums and their aggregate revision.
Preflight and runtime share the resolved validator from the caller's settings.
This verifies the local backend snapshot; deployed revision confirmation remains
an operational prerequisite before production rollout.
