# Stale listing inventory

- **Issue:** #17
- **Related:** [Identity, Deduplication and Change Detection](https://gitlab.com/auctra/auctra-scrapers/-/wikis/Identity-Deduplication-and-Change-Detection), [BAANKNET_SOURCE_CONTRACT.md](BAANKNET_SOURCE_CONTRACT.md) §5.3
- **Implementation:** [`ingestion/v1/inventory.py`](../ingestion/v1/inventory.py)

The scraper reports crawl evidence so the backend can review listings that may have disappeared. It never deletes or unpublishes listings.

## What the scraper sends

| When | Payload | Purpose |
| ---- | ------- | ------- |
| Run start | `mode`, `scope`, `startedAt` | Declares crawl intent and filters |
| Each batch record | `recordKey`, `observedAt`, hashes | Last-seen signal per submitted listing |
| Run complete | counts + `isComplete` | Whether this run is authoritative inventory |
| Local discovery JSON | `listingRefs` with `recordKey` | Operator audit trail (not sent to API) |

v1 `/complete` does **not** include an unbounded identity array. The API derives seen identities from **committed batch candidates**.

## When stale review is allowed

Stale/absence inference is allowed only when **both** are true:

1. API crawl run status is `COMPLETED` (scraper called `/complete` successfully)
2. `isComplete=true` on the complete payload

For BAANKNET launch crawl that means: paginate until source termination with **no** `end_page` or `max_pages` in source config.

## When stale review is never allowed

| Run outcome | Scraper behavior | Stale signal |
| ----------- | ---------------- | ------------ |
| Page bound set (`end_page` or `max_pages`; POC / dev) | `/complete` with `isComplete=false` | No |
| Discovery failed | No `/complete`; checkpoint may remain | No |
| Handoff permanently failed | `/fail`, no `/complete` | No |
| Ctrl+C / abort with resume planned | No `/complete`; run stays open on API | No |
| Partial discovery before crash | No `/complete` or `isComplete=false` | No |

## Counts

- `discoveredCount` — unique listing refs after same-run dedupe (`propertyDetailId`)
- `submittedRecordCount` — records durably accepted in batches
- `locallyRejectedCount` — listings rejected during mapping (e.g. missing required fields)

Duplicates on the same or later page do not inflate `discoveredCount`.

## Downstream expectation

After a **complete successful inventory run**, the backend may compare committed `recordKey` values against a prior complete run. Listings present before but absent now become **stale review candidates**. The backend owns thresholds, review workflow, and publication effects.

## Tests

[`tests/ingestion/v1/test_inventory.py`](../tests/ingestion/v1/test_inventory.py) and BAANKNET discovery/HTTP sink tests.
