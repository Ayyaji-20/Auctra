# Public property search on Postgres: technical guide

How `GET /api/v1/public/properties` works, why each part exists, and how to test and operate it.
Plain-language version: [PUBLIC_SEARCH_PREP.md](./PUBLIC_SEARCH_PREP.md). API parameters:
[PUBLIC_DISCOVERY.md](./PUBLIC_DISCOVERY.md). Decision record: [RFC_POSTGRES_PUBLIC_SEARCH.md](./RFC_POSTGRES_PUBLIC_SEARCH.md).

The list is served by Postgres only. Elasticsearch is not read or written for properties (the
`auctra-properties` index, its sync and `npm run index:properties` were removed). Elasticsearch is
still used for the admin review-case and catalogue-workflow lists.

---

## 1. Request flow

```
GET /public/properties?q=flat&city=Mumbai&sort=price_asc&limit=20&cursor=...
 │
 ├─ routes/public/properties.ts          Zod validation, alias handling (minPrice, radius, sort aliases)
 │
 └─ modules/discovery/publicPropertyList.service.ts  listPublicProperties()
      │
      ├─ publicPropertySearchQuery.ts     builds WHERE and ORDER BY as Prisma.sql fragments
      │
      ├─ one transaction on the read replica (dao/publicPropertySearch.dao.ts):
      │    1. SET LOCAL statement_timeout, pg_trgm.word_similarity_threshold
      │    2. count matches, capped at 10,001          → total, totalCapped, and the plan choice
      │    3. page query, limit + 1 rows                → ordered (publicId, currentAuctionId, sortValue)
      │
      ├─ http/pagination.ts pageFromRows  → page + nextCursor
      ├─ findPublicSearchRows (Prisma)    → rows with only the auction the search sorted by
      └─ toListItem (publicPropertyQuery.service.ts) → the same card shape as the detail page uses
```

---

## 2. Database design

### 2.1 The current auction lives on the property row

A property can have several auctions. The card shows one: status `SCHEDULED`, `OPEN` or `CLOSED`,
latest start first, no start date last, ties by id (same rule as `selectCurrentAuction`). Sorting and
filtering by price or date mean the current auction's price or date.

Computing that per request took 450–1000 ms per page on 300k properties, because every property's
auctions had to be resolved and sorted. So it is stored on `properties`:

| Column | Meaning |
|---|---|
| `current_auction_id` | the auction the card shows (NULL = not listable) |
| `current_auction_starts_at` | its start date |
| `current_reserve_price` | its reserve price |

Kept correct by a trigger on `auctions` (migration `20261116180000_public_search_postgres`):

- `refresh_property_current_auction(property_id)` (PL/pgSQL) selects the current auction with the
  index `auctions_property_current_idx` and updates the three columns only if they changed.
- `AFTER INSERT OR DELETE` refreshes the property; `AFTER UPDATE` runs only when `status`,
  `auction_starts_at`, `reserve_price` or `property_id` changed (so no-op "lock" updates skip it).
  A moved auction refreshes both the old and the new property.
- A trigger rather than app code: auctions are written in three places (catalogue materialisation,
  property edit, review-case outcome) plus scripts, and it runs in the same transaction.
- PL/pgSQL rather than `LANGUAGE sql`: the plan is cached; measured 0.3–0.7 ms per auction write
  against ~4 ms.

The application never writes these columns (noted on the fields in `schema.prisma`). They are
excluded from the approval hash in `pairCatalogueBinding.ts`, otherwise derived data would block
publishing.

### 2.2 Stored search words

`properties.search_text` (`tsvector`) holds the words of title, address line, locality and city, set
by the `properties_search_text` trigger on insert and when those columns change (migration
`20261117100000_public_search_text_column`). GIN index `properties_search_text_gin_idx`.

Stored, not computed per query: counting matches for common words read 133 ms when the words were
rebuilt per row, 23 ms from the stored column. A plain column with a trigger, not a `GENERATED`
column, because Prisma tries to drop the default of a generated column on the next migration.
Declared in Prisma as `Unsupported("tsvector")?`, so Prisma Client never reads or writes it.

Config `simple`: lower-cases and splits words, no stemming ("flats" does not match "flat").

### 2.3 Indexes

| Index | Used for |
|---|---|
| `properties_public_starts_asc_idx` | `COALESCE(current_auction_starts_at, 'infinity'), public_id` for date ascending |
| `properties_public_starts_desc_idx` | `COALESCE(current_auction_starts_at, '-infinity'), public_id` for date descending |
| `properties_public_price_idx` | `current_reserve_price, public_id` for both price directions |
| `properties_public_geo_idx` | latitude/longitude bounding box |
| `properties_search_text_gin_idx` | text search |
| `properties_{title,city,locality}_trgm_gin_idx` | typo matching (`pg_trgm`) |
| `properties_amenities_gin_idx` | "has all amenities" |
| `auctions_property_current_idx` | the trigger's lookup of a property's current auction |

The first four are partial (`WHERE status = 'ACTIVE' AND current_auction_id IS NOT NULL`), so they
hold listable rows only. `COALESCE` with ±infinity keeps undated auctions last in both directions
and keeps them comparable in keyset conditions (a NULL in `(a, b) > (x, y)` breaks paging).

Prisma ignores partial and expression indexes; plain GIN indexes are declared in `schema.prisma`.
After any schema change, check for drift with
`npx prisma migrate dev --create-only --name drift_check` (it must be empty).

---

## 3. Code

### 3.1 `modules/discovery/publicPropertySearchQuery.ts` (builds SQL)

Pure functions; no database access. Mirrors the filter groups of the API.

- `buildPublicSearchWhere(filters, { fuzzy, now })` joins:
  - always: `status = 'ACTIVE'`, `current_auction_id IS NOT NULL`, asset class (default `PROPERTY`)
  - `termConditions`: state, city, locality, property type (exact `=`)
  - `priceConditions`: `current_reserve_price` with `CAST(... AS numeric)` so the index is usable
  - `auctionDateConditions`: written on the active sort key so the sort index serves the range;
    `upcomingOnly` means "from now"; ±infinity bounds exclude undated auctions
  - `attributeConditions`: furnishing, floor, total floors, water, electricity, rooms, amenities `@>`
  - `geoConditions`: bounding box (index), then exact haversine with `LEAST(1, …)`; radius default 2 km
  - `textConditions`: one `plainto_tsquery` per word joined with `||` (any word), first 10 words;
    with fuzzy, words of 4+ letters also match `word <% city|locality|title`; no words → `FALSE`
- `buildPublicSearchOrder(sort)` returns the sort key, direction, keyset operator and value type.
- `searchTerms(q)` lower-cases, splits on anything that is not a letter, mark or digit (keeps Indic
  words whole), removes repeats, caps at 10.

### 3.2 `dao/publicPropertySearch.dao.ts` (runs SQL)

The only raw SQL in the codebase, because Prisma's query API cannot express text search, trigram
matching, keyset paging over expressions or `SET LOCAL`. Every value is a bound parameter;
`Prisma.raw` is used only for fixed keywords (`ASC`, `<`, `timestamptz`).

- `applySearchSettings` — `set_config(..., true)` = `SET LOCAL`, so settings never leak to other
  requests on a pooled connection.
- `countPublicSearchMatches` — `count(*)` over `LIMIT cap + 1`.
- `findPublicSearchPage` — two plans:
  - `walk-index`: `ORDER BY key, public_id LIMIT take` follows the sort index and stops early.
  - `collect-then-sort`: a `MATERIALIZED` CTE gathers all matches, then sorts. Used when there are
    few matches; otherwise a rare filter (measured: an amenities combination with no matches) makes
    `walk-index` read the whole index (1.4 s → 3.5 ms).
- `findPublicSearchRows` — normal Prisma `findMany`, loading only the auction id the search sorted
  by, so the card always shows the price it was sorted on.

### 3.3 `modules/discovery/publicPropertyList.service.ts`

- Decodes the cursor with the shared `decodeCursor` (`{ sortValue, id }`).
- Runs the search in one interactive transaction (needed for `SET LOCAL`); chooses
  `collect-then-sort` when matches ≤ 2,000.
- `mapSearchError`: Postgres `57014` (statement timeout) → `503 SEARCH_UNAVAILABLE`; class `22`
  (bad data) with a cursor → `400 INVALID_CURSOR`. Error codes come from `postgresErrorCode` in
  `infra/prismaErrors.ts` (Prisma `P2010`, `meta.code`).
- `pageFromRows` builds `nextCursor`; rows that stopped being public between the two queries are
  dropped (a page can rarely be one shorter).
- `total` = matches up to 10,000; `totalCapped` when more.

Settings: `PUBLIC_DISCOVERY_SEARCH_TIMEOUT_MS` (default 3000), `PUBLIC_SEARCH_FUZZY` (default on).

---

## 4. Edge cases

| Case | Behaviour |
|---|---|
| Several auctions | latest-starting publishable one is shown and used for sort/filter |
| Current auction cancelled | falls back to the next one; none left → property leaves the list |
| Auction moved to another property | both properties refreshed |
| Equal start times | lowest auction id wins; `public_id` breaks ties between properties |
| No start date | last in both date sorts; excluded by date filters and `upcomingOnly` |
| No-op auction update (row lock) | trigger skipped |
| Unpublish / archive | gone from the next request |
| `q` of only punctuation | no results |
| Very long `q` | first 10 words used |
| Hindi / Indic text | words kept whole |
| Typos | 4+ letter words, similarity ≥ 0.5; different names (Bangalore / Bengaluru) do not match |
| lat/lng without radius | 2 km |
| Property without coordinates | excluded from location searches |
| Bad or foreign cursor | `400 INVALID_CURSOR` |
| Slow query | cancelled at the timeout, `503 SEARCH_UNAVAILABLE` |
| Count over 10,000 | `total: 10000`, `totalCapped: true` |

Known risk: one approval path (`catalogueWrite.service.ts`, linked property) writes an auction
without updating the property first. A property edit on the same property at the same moment could
deadlock; Postgres aborts one transaction with a retryable error. Rare.

---

## 5. Measured performance

300,000 properties, 600,000 auctions, one laptop, one request at a time, warm cache.
Postgres = count + page query.

| Search | Elasticsearch (old) | Postgres |
|---|---|---|
| No filter, date sort | 54 ms | 14 ms |
| Deep page | 22 ms | ~11 ms |
| City | 23 ms | 25 ms |
| City + type + price, price sort | 29 ms | 27 ms |
| Text, rare word | 37 ms | 22 ms |
| Text, common words | 42 ms | ~25 ms (stored `search_text`) |
| Geo 5 km | 19 ms | 18 ms |
| Amenities | 17 ms | 25 ms |
| Upcoming only | 19 ms | 19 ms |
| No results | 8 ms | 5 ms |

Not measured yet: many concurrent users, and millions of properties. The count is the part that
grows with data (it is capped at 10,000); finding a page stays fast because it stops after `limit`
rows.

---

## 6. Testing

Automated (each `vitest run` creates its own database with all migrations; never run two at once):

```bash
npx vitest run test/unit/discovery test/http/publicPropertySearch.test.ts test/http/publicPropertyList.test.ts test/http/publicProperties.test.ts
```

| File | Covers |
|---|---|
| `test/unit/discovery/publicPropertySearchQuery.test.ts` | word splitting, parameters never in SQL text, fuzzy rules, 2 km default, upcoming, sort keys |
| `test/unit/discovery/publicPropertyList.test.ts` | timeout → 503, bad cursor → 400 |
| `test/http/publicPropertySearch.test.ts` | trigger fallback, unpublish, typos, location default, undated auctions, paging with ties, bad cursors |
| `test/http/publicPropertyList.test.ts`, `publicProperties.test.ts` | every filter, paging, rate limit, cards, detail |

Manual: the Postman collection `postman/Auctra-Public-Search.postman_collection.json` (41 requests
with checks; `postman/` is git-ignored, so it is local). Run it in the Postman app (Run collection)
or `postman collection run postman/Auctra-Public-Search.postman_collection.json`.

Database checks:

```sql
-- every listable property's stored current auction matches the rule (expect no rows)
SELECT p.id FROM properties p
WHERE p.current_auction_id IS DISTINCT FROM (
  SELECT a.id FROM auctions a
  WHERE a.property_id = p.id AND a.status IN ('SCHEDULED','OPEN','CLOSED')
  ORDER BY a.auction_starts_at DESC NULLS LAST, a.id LIMIT 1);
```

Use `EXPLAIN (ANALYZE, BUFFERS)` on a page query to confirm it uses `properties_public_*_idx`.

---

## 7. Operating it

- Deploy: the two migrations need `CREATE EXTENSION pg_trgm` permission. Index creation blocks writes
  to `properties` while it runs (seconds at current size).
- No search index to rebuild or repair. The old `auctra-properties` Elasticsearch index can be
  deleted (`npm run es:reset` deletes it).
- If `PUBLISHABLE_AUCTION_STATUSES` changes in `auctionVisibility.ts`, the status list in the trigger
  function and the partial index must change too (new migration).
- Changing which fields are searchable means changing the `properties_search_text` trigger function
  and backfilling `search_text` (new migration).
