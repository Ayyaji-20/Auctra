# BAANKNET parser fixtures

Redacted listing-filter responses used by parser contract tests. CI must not call the live website.

Issue: #4  
Source contract: [docs/BAANKNET_SOURCE_CONTRACT.md](../../../docs/BAANKNET_SOURCE_CONTRACT.md)

## Provenance

| Item | Value |
|---|---|
| Capture date | 2026-08-18 |
| Browser page | `https://baanknet.com/property-listing` |
| Discovery API | `POST https://baanknet.com/api/v1/property/detail/property-filter` |
| Filters | `cityId=3974` (Bengaluru), `bankId=11` (Union Bank of India) |
| Request page / limit | `page=1`, `limit=10` |
| Listing inspect URL | `https://baanknet.com/property-detail/{propertyDetailId}` |

These files are trimmed, representative envelopes — not a full page-1 dump. Record IDs match the #5 section 11 sample (`293156`, `289007`, `293890`). Live page-1 membership changes over time; do not replace a fixture just because today’s listing order moved.

## Detail and enrichment fixtures
 
Listing `_source` already contains the base POC fields. Additional detail fixtures (`detail_normal.json`, `property_detail_normal.json`, `property_detail_nested_labels.json`, `detail_malformed.json`) cover optional enrichment (branch, bankPropertyId, nested propertySubType) and document attachments.

## Files

| File | Variation |
|---|---|
| `listing_normal.json` | `293156` — scheduled auction, area, usable locality |
| `listing_missing_optional.json` | `289007` — no auction, `area=0`, null locality |
| `listing_line1_type_token.json` | `293890` — `locality=RESIDENTIAL` → map `line1` from `propertyTitle` |
| `listing_missing_required.json` | `propertyDetailId` missing — required-field reject |
| `listing_malformed_envelope.json` | `data.data` is not a list — envelope failure |
| `listing_page1_duplicate_hit.json` | Same page repeats `propertyDetailId` 1001 — same-run dedupe (#9) |
| `listing_page1_envelope.json` | Synthetic page 1 of 2 (2 hits, page size 2) — discovery continues |
| `listing_last_short_page.json` | Synthetic last page — `currentPage >= totalPages` stop |
| `listing_empty_past_end.json` | Empty `data.data` — empty-page stop (not a transport error) |
| `listing_builtup_area.json` | `area=0`, `builtUpArea=1245`, photo URL with file id |
| `listing_missing_branch.json` | No `departmentName` / `propertyUniqueId` — detail fill case |
| `detail_normal.json` | Redacted `GET /detail/{id}` — branch + bankPropertyId |
| `property_detail_normal.json` | Redacted property-detail docs/photos |
| `property_detail_nested_labels.json` | Live-shaped nested `propertySubType` / possession / district objects |
| `detail_malformed.json` | Detail `data` is not an object — enrichment skipped |

PII is redacted (`ownerName`, `borrowerName`, `borrowerAddress`, `inspectionMobileNo`, `guarantor*`, `bankAddress`, `photos`, `displayImage`). Do not commit cookies, tokens, or unredacted personal data.

## Refresh

1. Fetch the listing filter API with the launch-scope body (same URL and filters as above).
2. Keep fixtures small: one variation per file, not the whole live page.
3. Redact personal and transient fields listed above.
4. Preserve raw values needed to prove a transform (`propertyTitle` when locality is a type token, `area=0`, auction timestamps).
5. In the merge request, say what changed on BAANKNET and why the fixture was added or updated.
6. Re-run: `pytest tests/scrapers/sources/baank_net -q`

Do not treat live `baank_net_properties.json` as the contract source.
