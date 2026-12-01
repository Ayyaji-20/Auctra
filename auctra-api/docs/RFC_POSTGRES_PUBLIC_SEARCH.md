# RFC: Postgres instead of Elasticsearch for public property search

Status: **implemented** (branch `Client-Search`, November 2026).
Technical guide: [PUBLIC_SEARCH_POSTGRES_GUIDE.md](./PUBLIC_SEARCH_POSTGRES_GUIDE.md).

## Decision

`GET /api/v1/public/properties` is served by Postgres only. The Elasticsearch property index
(`auctra-properties`), its sync on publish/unpublish/archive/document review, and
`npm run index:properties` are removed. Elasticsearch remains for the admin review-case and
catalogue-workflow lists.

## Why

| Before (Elasticsearch) | Now (Postgres) |
|---|---|
| Every publish or edit copied into ES; a failed copy left the list stale until a repair script ran | The list reads the tables the admin writes; changes are visible on the next request |
| ES returned ids, Postgres loaded rows and dropped unpublished ones, retrying up to 5 rounds | One query selects, filters, sorts and pages; Prisma loads the page |
| No typo tolerance | `pg_trgm` typo matching on words of 4+ letters |
| Index, sync code, repair and reset scripts to maintain | Two migrations, no index to repair |

Elasticsearch never sorted by relevance in this API (always date or price) and showed one total, so
nothing it uniquely provides was in use.

## Design in short

1. The current auction (rule of `selectCurrentAuction`) is copied onto `properties`
   (`current_auction_id`, `current_auction_starts_at`, `current_reserve_price`) by a trigger on
   `auctions`. Computing it per request took 450–1000 ms per page at 300k properties.
2. Search words are stored in `properties.search_text` by a trigger, with a GIN index.
3. Partial B-tree indexes serve each sort; keyset paging with `public_id` as tie-breaker.
4. The service counts matches (capped at 10,000), then picks a query plan: few matches → gather and
   sort; many → walk the sort index.
5. One raw SQL query (bound parameters only) selects the page; Prisma loads the rows.

## Results

Measured on 300,000 properties / 600,000 auctions, single requests, warm cache (full table in the
guide, §5): Postgres was equal to or faster than Elasticsearch for every query shape after the
`search_text` column was added (common-word text search: ~25 ms vs 42 ms). Trigger write cost:
0.3–0.7 ms per auction change.

All existing public list tests pass unchanged against Postgres (except two that tested Elasticsearch
outages and stale documents), plus new unit and HTTP tests for the search.

## Differences from the Elasticsearch version

- Typo matching is new (switch off with `PUBLIC_SEARCH_FUZZY=false`).
- Ties within descending sorts are ordered by `public_id` descending (was ascending). Only the order
  within equal prices or dates differs.
- `upcomingOnly` with `auctionStartsAfter`: `upcomingOnly` wins (same as before).
- `total` counts real, currently listable properties (ES could count documents that were later
  dropped).

## Open items

- Load test: millions of properties and concurrent users.
- Synonyms (Bangalore/Bengaluru, Bombay/Mumbai, Gurgaon/Gurugram).
- Rare deadlock path in `catalogueWrite.service.ts` (auction written before its property is locked).
- Delete the retired `auctra-properties` index in each environment (`npm run es:reset` or by hand).
