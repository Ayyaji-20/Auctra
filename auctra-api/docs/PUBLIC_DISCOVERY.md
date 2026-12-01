# Public property discovery

Start-to-end map: [END_TO_END_FLOW.md](./END_TO_END_FLOW.md).

Only properties whose `properties.status` is `ACTIVE` and that have a current
auction are listed. Search runs in PostgreSQL only (no Elasticsearch), so a
publish, unpublish, archive or auction change shows up immediately.
How it works and why: [PUBLIC_SEARCH_POSTGRES_GUIDE.md](./PUBLIC_SEARCH_POSTGRES_GUIDE.md).

## List and search

`GET /api/v1/public/properties`

Anonymous. Unknown query keys are rejected (`400 INVALID_QUERY`).

Optional query parameters:

- `q` — text query (1–2000 characters) over title, address, locality and city.
  A property matches if **any** word matches (first 10 words). Words of 4+ letters
  also match close misspellings ("kotrud" → Kothrud) unless `PUBLIC_SEARCH_FUZZY=false`.
  A query with no words (for example `!!!`) matches nothing.
- `stateCode`, `city`, `locality` and the attribute filters are exact, case-sensitive matches
- `stateCode`, `city`, `locality`, `propertyType`, `assetClass`
- `lat`, `lng` — WGS84 coordinates; must be sent together
- `radiusKm` — geo radius in kilometres (default `2`, max `50`); requires `lat` and `lng`
- `radius` — alias for `radiusKm`; accepts `2`, `2km`, or `2 km`
- `reservePriceMin`, `reservePriceMax` (min must be ≤ max)
- `minPrice`, `maxPrice` — aliases for `reservePriceMin` / `reservePriceMax`
- `auctionStartsAfter`, `auctionStartsBefore` (after must be before the before bound)
- `upcomingOnly` — `true` / `false`; when true, auction start is at or after now
- `furnishing`, `floor`, `totalFloors`, `rooms`, `waterAvailability`, `electricityStatus`
- `amenities` — comma-separated or repeated; property must include every value
- `sort` — ordering criteria. Supported canonical options:
  - `date_asc` (default): Starting soonest (`auctionStartsAt` ascending).
  - `date_desc`: Starting latest (`auctionStartsAt` descending).
  - `price_asc`: Lowest reserve price first (`reservePrice` ascending).
  - `price_desc`: Highest reserve price first (`reservePrice` descending).
  Supported client aliases:
  - `soonest` (canonicalized to `date_asc`)
  - `latest` (canonicalized to `date_desc`)
  - `price_low_to_high` (canonicalized to `price_asc`)
  - `price_high_to_low` (canonicalized to `price_desc`)
- `cursor`, `limit` — `limit` 1–100, default 20

The listed auction of a property is its current one: status `SCHEDULED`, `OPEN`
or `CLOSED`, latest start first. Its price and date drive the price/date filters
and sorts. Auctions without a start date sort last in both date orders and are
excluded by date filters and `upcomingOnly`.
Default order is `date_asc`. Every sort uses `publicId` as a tie-breaker in the
same direction, so equal dates or prices page deterministically.
Pagination uses an opaque `meta.nextCursor` (bookmark of the last row); it does
not skip or duplicate rows. `data.total` counts matches up to 10,000;
`data.totalCapped` is `true` when there are more. `meta.limit` echoes the page size so
clients can page with `hasMore = nextCursor != null` and show “N properties”
from `total`. Filters are applied as sent (no uppercase or trim on listing
text fields).

The response contains compact cards with title, address, property type, current
auction price/date, source label, and an approved public thumbnail when one is
available.

### Protection

- Anonymous rate limit: 60 requests / 60 seconds / IP by default
  (`PUBLIC_DISCOVERY_RATE_LIMIT_MAX`, `PUBLIC_DISCOVERY_RATE_LIMIT_WINDOW_MS`).
  Exceeding the cap returns `429 RATE_LIMITED` (`retryable: true`).
- A search query running longer than `PUBLIC_DISCOVERY_SEARCH_TIMEOUT_MS`
  (default 3000) is cancelled by Postgres and returns `503 SEARCH_UNAVAILABLE`
  (`retryable: true`).
- A cursor that was not issued by this API returns `400 INVALID_CURSOR`.

## Detail

`GET /api/v1/public/properties/:publicId`

The response joins the reviewed property, current auction, active source
listing, and approved public documents. Asset URLs are short-lived signed S3
URLs. Draft, unknown, and archived public IDs all return `404`.

Raw source snapshots, storage paths, internal IDs, private/rejected documents,
and operator metadata are never returned.

## Asset review

Listing approval also reviews persistable files. GET review-case/candidate
detail returns signed preview URLs. On approve, omitted checksums default to
**PHOTO public** and other types private; optional `documents` overrides
`isPublic`. Reviewed files are stored as `APPROVED`.

Authorized publishers can still change an asset later with:

`PATCH /api/v1/operations/property-documents/:id/review`

Approval explicitly chooses whether the asset is public. Rejection always keeps
it private and records the reason. The request uses the document `version` to
prevent stale updates.

## Publication behavior

- Approve: create/update catalogue rows as `DRAFT`.
- Publish: set `ACTIVE`; the property is listed immediately.
- Unpublish: return to `DRAFT`; it leaves the list immediately.
- Archive: set `ARCHIVED`; it leaves the list immediately.
- Auction changes (new, cancelled, re-priced, moved) update the property's
  current auction through a database trigger in the same transaction.
- There is no search index to repair.
