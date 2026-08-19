# BAANKNET Source Contract

- **Status:** Observed contract for the initial BAANKNET adapter
- **Issue:** #5
- **Parent:** #3
- **Last reviewed:** 2026-08-18
- **Evidence:** live listing API observation + 10-record launch-scope dump (`baank_net_properties.json`, gitignored)
- **Wiki mirror:** [GitLab wiki — #5 Document the BAANKNET source contract](https://gitlab.com/auctra/auctra-scrapers/-/wikis/#5-Document-the-BAANKNET-source-contract-and-launch-crawl-scope)
- **Related wiki:** BAANKNET Implementation Guide, Identity/Deduplication and Change Detection, Backend Ingestion Contract

This document records how the initial BAANKNET scraper discovers and identifies listings before the POC is expanded. Values are observed source evidence. Do not invent missing fields.

## 1. Discovery flow

```text
Configured run (default: Bengaluru + Union Bank of India)
  -> POST listing filter API
  -> read hits from data.data[]._source
  -> same-run dedupe by BAANKNET:{propertyDetailId}
  -> skip records missing required fields (record why)
  -> optional detail fetch (not required for current required fields)
  -> normalize into AuctionSubmission
  -> stop on source termination, configured limit, or failure
```

HTML listing pages are not the discovery source. The website already uses the JSON API below.


| Recorded item       | Meaning                                                    | BAANKNET value                                                        |
| ------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| Continuation state  | Where pagination stopped so the run can continue or resume | Request `"page": 1, 2, 3…` (**1-based** — first page is `1`, not `0`) |
| Listing URL         | Canonical link to inspect one listing                      | `https://baanknet.com/property-detail/{propertyDetailId}`             |
| Stable listing id   | Primary identity for “this BAANKNET listing”               | `propertyDetailId` in listing `_source`                               |
| Stable auction id   | Identity for the auction event, when one exists            | `auctionId` when `isAuctionAvailable=true`; otherwise null            |
| Crawl-scope filters | Which slice of BAANKNET this run covered                   | `cityId` + `bankId` in POST body (default `3974` + `11`)              |
| Run result          | Whether the run finished fully, stopped early, or failed   | `complete` / `limited` / `partial` / `failed` (section 5)             |


Example after processing page 3 of a Bengaluru + Union Bank run:

```text
Continuation state:  page = 3
Crawl-scope filters: cityId = 3974, bankId = 11
Run result:          partial   (if interrupted before the last page)

For listing 293156:
  Stable listing id: 293156
  Stable auction id: 339016
  Listing URL:       https://baanknet.com/property-detail/293156
```

Page position is never listing identity. A listing may move between pages on a later run.

## 2. Supported entry points

### 2.1 Listing discovery (required)


| Item         | Observed value                                                        |
| ------------ | --------------------------------------------------------------------- |
| Browser page | `https://baanknet.com/property-listing`                               |
| API method   | `POST`                                                                |
| API URL      | `https://baanknet.com/api/v1/property/detail/property-filter`         |
| Content-Type | `application/json`                                                    |
| Origin       | `https://baanknet.com`                                                |
| Referer      | `https://baanknet.com/property-listing`                               |
| User-Agent   | Browser-like header; the public API rejects empty/non-browser clients |


Request body shape:

```json
{
  "search": {
    "cityId": 3974,
    "bankId": 11
  },
  "range": {},
  "sort": {
    "type": "mostrecent",
    "postedSince": ""
  },
  "page": 1,
  "limit": 10
}
```

Observed filter behavior:

- `search.cityId` + `search.bankId` reliably restrict results.
- `search.bankName` / `search.cityName` are not reliable crawl-scope keys. Use IDs.
- `range` is unused for launch scope.
- `sort.type=mostrecent` is the observed default order. Sort order is not identity.

### 2.2 Listing / canonical inspect URL


| Item    | Observed value                                            |
| ------- | --------------------------------------------------------- |
| Pattern | `https://baanknet.com/property-detail/{propertyDetailId}` |
| Example | `https://baanknet.com/property-detail/293156`             |


This is `source_url`. The listing API does not return a URL field; derive it from `propertyDetailId`. Page number is never part of the URL.

### 2.3 Detail-page flow

Listing `_source` already contains the required POC fields. A valid `AuctionSubmission` does not require a detail call.

```text
Listing hit
  -> map required fields from _source
  -> if required fields missing: skip the record (section 6); do not call detail to invent them
  -> if later issue needs address/docs/EMD amount:
        GET /api/v1/property/detail/{propertyDetailId}
          and/or
        GET /api/v1/property/detail/property/{propertyDetailId}
  -> listing _source wins for fields already present
  -> detail fills only empty optional fields
  -> if optional detail fails: keep the listing-derived record; log; do not fail the run
```


| Method | URL                                                   | Use when                      | Observed extra evidence                                                  |
| ------ | ----------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------ |
| `GET`  | `/api/v1/property/detail/{propertyDetailId}`          | later address/branch work     | `propertyAddress`, `branch`, `bankPropertyId`                            |
| `GET`  | `/api/v1/property/detail/property/{propertyDetailId}` | optional; not required for #5 | `propertyDocuments` (schema unobserved), `npaAmount`, `propertyUniqueId` |


Detail request headers: `Accept: application/json`, `Origin: https://baanknet.com`, `Referer: https://baanknet.com/property-detail/{propertyDetailId}`.

`npaAmount` is NPA outstanding, not reserve or EMD. Do not map it to `reserve_price` or `emd_amount`.

Issue #7 / #8 owns implementing optional detail fetch. This contract only defines the flow.

## 3. Launch crawl scope

Default target unless configuration overrides it:


| Dimension               | Default                                          | Source key                |
| ----------------------- | ------------------------------------------------ | ------------------------- |
| City                    | Bengaluru                                        | `cityId = 3974`           |
| Bank                    | Union Bank of India                              | `bankId = 11`             |
| Asset class             | Immovable properties returned by the listing API | implicit in this endpoint |
| POC / development limit | first page, `limit = 10`                         | `page`, `limit`           |
| POC run mode            | `LIMITED`                                        | local run metadata        |
| POC completeness        | `isComplete = false`                             | local run metadata        |


### Configuration override


| Rule                 | Contract                                                                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default              | `cityId=3974`, `bankId=11`                                                                                                                                                                                                                        |
| Override             | configuration may replace `cityId` and/or `bankId`                                                                                                                                                                                                |
| Override keys        | numeric IDs only, never `bankName` / `cityName`                                                                                                                                                                                                   |
| Invalid override     | fail before crawl starts                                                                                                                                                                                                                          |
| Page / record cap    | If set, the run is `limited` and `isComplete=false`. Stops after the configured page or record count.                                                                                                                                             |
| No page / record cap | Crawl **all listings matching the configured filters** (`cityId` + `bankId`): loop `page=1..totalPages` until section 4 termination. Run state `complete`, `isComplete=true`. This is **not** the entire BAANKNET site — only the filtered scope. |
| Settings placement   | POC env vars in this repo: `BAANK_NET_CITY_ID`, `BAANK_NET_BANK_ID`, `BAANK_NET_PAGE`, `BAANK_NET_LIMIT` (see `config/settings.py`)                                                                                                              |


Removing the cap does **not** remove the filters. Default filters still restrict to Bengaluru + Union Bank (~194 listings on 2026-08-18). Crawling every city and bank on baanknet.com is section 3.1 “Full BAANKNET site” and is outside launch scope.

### In scope

- Listings returned by the filter API for the configured `cityId` + `bankId`.
- Records with or without a live auction (`isAuctionAvailable` true or false).
- Required-field mapping from listing `_source`.

### Out of scope / exclusion boundaries

- Other cities or banks, unless configuration replaces the default IDs.
- Movable-asset / bidder / login flows.
- HTML scraping as the primary discovery mechanism.
- OCR or downloading auction-notice PDFs in this issue.
- Using `page`, `_score`, or `sort` as listing identity.
- Reporting missing/stale listings from a limited, partial, or failed run.
- Fabricating EMD amount, currency code, area, or auction status.

A limited 10-record run is not a complete inventory of Bengaluru + Union Bank.

### 3.1 Run modes (POC vs complete launch vs full site)

Three distinct modes. Do not confuse them.


| Run mode                  | Filters                                        | Request pattern                     | Stop when                   | Run state  | `isComplete`           |
| ------------------------- | ---------------------------------------------- | ----------------------------------- | --------------------------- | ---------- | ---------------------- |
| **Development / POC**     | `cityId=3974`, `bankId=11`                     | `page=1`, `limit=10`                | after 10 records (issue #2) | `limited`  | `false`                |
| **Complete launch crawl** | same launch filters                            | `page=1..totalPages`, no record cap | section 4 termination       | `complete` | `true`                 |
| **Full BAANKNET site**    | no city/bank filter (or broad inventory scope) | not defined in launch scope         | n/a                         | n/a        | needs product decision |


**Development / POC** — for local proof only. Fetch one page with a small limit. Write `runMode=LIMITED`. Never report as a complete inventory.

**Complete launch crawl** — exhaust **all data for the configured filters** (default: Bengaluru + Union Bank). No page/record cap: paginate until section 4 termination. Does not crawl the whole BAANKNET site.

```text
page = 1
repeat:
  POST /detail/property-filter
    search: { cityId, bankId }   # default 3974, 11 unless config overrides
    page, limit, sort: mostrecent
  for each hit in data.data:
    read _source
    dedupe by BAANKNET:{propertyDetailId}
    map or skip (section 6)
  if currentPage >= totalPages OR data.data is empty:
    stop  -> run state = complete
  page += 1
```

Observed on 2026-08-18: **194 listings**, **20 pages** at `limit=10`. That count will change.

## 4. Pagination and termination

Page-based pagination.


| Field                       | Role                                           |
| --------------------------- | ---------------------------------------------- |
| Request `page`              | 1-based page number                            |
| Request `limit`             | page size                                      |
| Response `data.currentPage` | echo of requested page                         |
| Response `data.total`       | matching listing count for the current filters |
| Response `data.totalPages`  | `ceil(total / limit)`                          |
| Response `data.data`        | hit array                                      |


Observed envelope (`limit = 10`, launch scope):

```json
{
  "data": {
    "data": [
      {
        "_index": "psba_property",
        "_id": "293890",
        "_score": 0,
        "_source": {},
        "sort": []
      }
    ],
    "total": 194,
    "currentPage": 1,
    "totalPages": 20,
    "success": true
  },
  "message": "Okay",
  "status": 200
}
```

Hit wrapper fields `_score` and `sort` are search artifacts. Do not store them as identity. `_id` equals `propertyDetailId`; prefer `propertyDetailId`.

### Observed last-page behavior (`limit = 10`, launch scope)


| Request    | Hits        | `currentPage` | `totalPages` | `total` | HTTP |
| ---------- | ----------- | ------------- | ------------ | ------- | ---- |
| `page=20`  | 4 (< limit) | 20            | 20           | 194     | 200  |
| `page=21`  | 0           | 21            | 20           | 194     | 200  |
| `page=999` | 0           | 999           | 20           | 194     | 200  |


### Stop conditions, in order

1. **Primary:** `currentPage >= totalPages` after processing that page.
2. **Empty page:** `data.data` is an empty list.
3. **Short page:** hit count `< limit` on the last page.
4. **Safety:** repeated page number with no new identities, or a page beyond `totalPages` after the last non-empty page, must not loop. Fail the discovery path if continuation state does not advance.

Do not treat HTTP 200 + empty list as a transport error. It is a valid past-the-end page.

A **limited** run stops at the configured cap, writes `runMode=LIMITED`, `isComplete=false`, and must not be reported as complete.

## 5. Run result states

The adapter must record exactly one of:


| State      | When                                                                                                                                       | `isComplete` | May signal missing listings?                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ------------------------------------------------------- |
| `complete` | reached source termination (section 4) with no cap and no failure                                                                          | `true`       | yes, after a successful inventory of the declared scope |
| `limited`  | a configured page/record cap stopped the run                                                                                               | `false`      | no                                                      |
| `partial`  | some pages were processed, then the process stopped before termination and before a configured cap (interrupt / abort with resume planned) | `false`      | no                                                      |
| `failed`   | transport exhausted, permanent source error, or pagination loop                                                                            | `false`      | no                                                      |


A complete BAANKNET run, for this source contract, means discovery reached the termination signal, no development cap stopped it, and every fetched page was processed or the run was explicitly failed. Batch sink / checkpoint acceptance is owned by later issues; do not call a limited POC run complete.

The scraper never deletes or unpublishes a property. Only a `complete` run of the declared scope may support a stale-listing candidate. The backend owns that decision.

## 6. Required-field reject rules

Populate only evidence-backed values. Keep `None` for unknown optional fields.

Skip the record and continue the run when any required field is missing after mapping. Log `propertyDetailId` when known, the missing field names, and do not invent defaults.


| Field                    | Skip if                                          |
| ------------------------ | ------------------------------------------------ |
| `external_id`            | `propertyDetailId` missing                       |
| `bank_name`              | `bankName` empty                                 |
| `property.address.city`  | `cityName` empty                                 |
| `property.address.state` | `stateName` empty                                |
| `property.address.line1` | no usable line after the line1 rule in section 9 |


Do **not** skip for missing auction, EMD amount, area, photos, contact, or `auctionId`. Those are optional.

A missing selector / unexpected listing envelope fails the fetch with a source-specific diagnostic. Do not replace it with an empty success.

## 7. Stable source identifiers

```text
source_identity = "BAANKNET" + ":" + external_id
```

Never compare un-namespaced IDs across sources. The backend owns canonical property matching.


| Concept                 | BAANKNET field             | Observed stability                                                              | Scraper use                                                       |
| ----------------------- | -------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Source listing / record | `propertyDetailId`         | Present and unique in all 10 records; equals hit `_id`                          | **Primary** `external_id` / `sourceRecordId`                      |
| Source property         | `propertyUniqueId`         | Present and unique in all 10; bank-issued code shown on the site as Property ID | `external_property_id` / `sourcePropertyId`                       |
| Auction event           | `auctionId`                | Present only when `isAuctionAvailable=true` (1 of 10)                           | Auction identity, not listing identity                            |
| Elasticsearch hit id    | `_id`                      | Same as `propertyDetailId`                                                      | Do not prefer over `propertyDetailId`                             |
| Bank customer           | `customerId`               | Present, unique in sample                                                       | Not a listing/property/auction id; do not use                     |
| Source image            | `photos[]` URL file id     | Path `.../Property/Images/{date}/{propertyDetailId}/{fileId}.{ext}`             | Document metadata; image identity = `{propertyDetailId}:{fileId}` |
| Source legal docs       | detail `propertyDocuments` | **Not in listing `_source`; schema unobserved**                                 | Stable id not defined in #5; see open question 10                 |


### Chosen keys

- **Listing identity:** `BAANKNET:{propertyDetailId}`
- **Property identity:** `propertyUniqueId` when present (example: `UBINBLRBLS3654`)
- **Auction identity:** `auctionId` when present (example: `339016`). If `auctionId` is null, there is no observed auction event for that listing on this run.
- **Image document identity:** `{propertyDetailId}:{fileId}` from the photo URL (example: `293156:621079`).
- **Legal document identity:** not observed in listing payload; do not invent. Deferred to #4 fixture capture and open question 10.

### Same-run deduplication

Key: `BAANKNET:{propertyDetailId}` (or fallback fingerprint if `propertyDetailId` is missing).

Maintain a run-scoped **seen set** keyed by that identity.


| Situation                                                     | Behavior                                                      |
| ------------------------------------------------------------- | ------------------------------------------------------------- |
| Same `propertyDetailId` on the **same page** twice            | Log duplicate; **skip** second emit; **continue** the run     |
| Same `propertyDetailId` on a **later page** in the same run   | Same: skip second emit; do not fail                           |
| **Same page number** fetched again with **no new identities** | Pagination loop — **fail** discovery (section 4, stop rule 4) |
| **Next run** sees a listing again                             | Seen set was reset; emit again so updates can be detected     |


The seen set is run-scoped. It **resets on the next run** so previously seen listings are revisited and change detection works.

Crash/resume re-fetching an already-processed page is handled in later checkpoint issues (#10–#13). Until then, treat an interrupted run as `partial` and dedupe again within the resumed run using the same key.

### Fallback fingerprint

Not required while `propertyDetailId` is present.

If it is missing:


| Item                 | Contract                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `identity.strategy`  | `FALLBACK`                                                                                        |
| `fingerprintVersion` | `1`                                                                                               |
| Ordered inputs       | normalized `line1`, `propertyType`+`propertySubType`, `area_value`+`area_unit`, city, postal code |
| Exclude              | reserve price, auction dates, status, photos, page, `_score`, `sort`                              |
| Ambiguous match      | send for downstream review; do not auto-merge                                                     |
| Evidence             | keep the raw fields used to build the fingerprint                                                 |


## 8. Identity vs change hashes

Do not use one hash for both questions. 

`hashVersion`: `1`

### listingHash (property/listing data)

Include, after normalization, in deterministic order:

- `property.title` / `property.description`
- `property.property_type`
- address `line1`, city, state, postal code
- `area_value` + `area_unit`
- `possession_status`
- `propertyUniqueId`
- stable image ids `{propertyDetailId}:{fileId}` sorted

Exclude: reserve price, EMD, auction dates/status/`auctionId`, `_score`, `sort`, cookies, signed query strings, page number.

A formatting-only change must not change this hash. An address/type/area change must.

### auctionHash (auction event data)

Include, after normalization, in deterministic order:

- `reserve_price`
- `emd_amount` when present
- `emd_deadline_at` / `emdStartTime`
- `auction_start_at` / `auction_end_at`
- `inspection_at`
- raw `auctionStatus` and `isAuctionAvailable`
- `auctionId`
- `bank_name` / `bank_branch`
- auction-notice document ids when observed (legal docs not in scope for #5 mapping)

A reserve-price change must change `auctionHash` and must **not** change `BAANKNET:{propertyDetailId}`.

### Outcomes


| Identity           | Data hash | Meaning                                 |
| ------------------ | --------- | --------------------------------------- |
| Same               | Same      | Unchanged observation                   |
| Same               | Different | Existing source listing/auction changed |
| New                | Any       | Newly observed source listing           |
| Ambiguous fallback | Any       | Review; do not auto-merge               |


## 9. Field mapping

The Python model is the internal normalization model, not the HTTP wire contract. Wire serialization (`camelCase`, decimal money, `SQ_FT`) is issue #12.


| Model field                    | Source field(s)                                               | Required now                | Mapping rule                                                                                    |
| ------------------------------ | ------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------- |
| `source_name`                  | constant                                                      | Yes                         | `BAANKNET`; source authority on the wire comes from the API scraper credential, not the payload |
| `external_id`                  | `propertyDetailId`                                            | Yes                         | string form, e.g. `"293156"`                                                                    |
| `external_property_id`         | `propertyUniqueId`                                            | No                          | pass through                                                                                    |
| `source_url`                   | derived                                                       | Yes when available          | `https://baanknet.com/property-detail/{propertyDetailId}`                                       |
| `bank_name`                    | `bankName`                                                    | Yes                         | trim/collapse whitespace only                                                                   |
| `bank_branch`                  | `departmentName`                                              | No                          | branch/department label                                                                         |
| `property.property_type`       | `propertyType` + `propertySubType`                            | Yes                         | see type table; `OTHER` if insufficient                                                         |
| `property.address.line1`       | `propertyTitle`, then `locality`, then `borrowerAddress`      | Yes                         | do not prefer `locality` when it is a type token such as `RESIDENTIAL` or empty                 |
| `property.address.city`        | `cityName`                                                    | Yes                         | trim/collapse whitespace                                                                        |
| `property.address.state`       | `stateName`                                                   | Yes                         | trim/collapse whitespace                                                                        |
| `property.address.postal_code` | `pincode`                                                     | No                          | string                                                                                          |
| `property.address.country`     | none                                                          | No                          | `IN` is the model default, not a BAANKNET field                                                 |
| `property.title`               | `propertyHeading`                                             | No                          | short title                                                                                     |
| `property.description`         | `propertyTitle`                                               | No                          | long legal description; preserve raw text                                                       |
| `property.area_value`          | `area` if `> 0`; else `builtUpArea` if `> 0` pending Q4       | No                          | `0` means missing, not zero area                                                                |
| `property.area_unit`           | `measurementAbb` / `measurementName`                          | No                          | emit only with a value; never convert                                                           |
| `reserve_price`                | `propertyPrice`; corroborate with `auctionPrice` when present | No, expected when published | decimal-safe numeric INR; no currency code in source                                            |
| `emd_amount`                   | **not in listing** `_source`                                  | No                          | leave `None`                                                                                    |
| `currency`                     | **not in source**                                             | No                          | serializer uses `INR`; do not claim the source sent it                                          |
| `auction_start_at`             | `auctionStartTime`                                            | No                          | ISO-8601 UTC as published                                                                       |
| `auction_end_at`               | `auctionEndTime`                                              | No                          | ISO-8601 UTC as published                                                                       |
| `emd_deadline_at`              | `emdEndTime`                                                  | No                          | deadline only; not an amount                                                                    |
| `inspection_at`                | `inspectionStart`                                             | No                          | often null                                                                                      |
| `possession_status`            | `propertyPossessionType`                                      | No                          | e.g. `Symbolic`                                                                                 |
| `contact_name`                 | `inspectionName`                                              | No                          | present when auction is scheduled                                                               |
| `contact_phone`                | `inspectionMobileNo`                                          | No                          | present when auction is scheduled                                                               |
| auction status                 | `isAuctionAvailable`, `auctionStatus`                         | n/a                         | Python model has no status field; v1 wire has `auction.status`; keep raw code until Q2          |
| images                         | `photos[]`                                                    | No                          | capture URL + `{propertyDetailId}:{fileId}`; not listing identity                               |


When a transform is non-trivial (`area=0` → missing, `locality=RESIDENTIAL` → `propertyTitle`, subtype → enum), keep the raw source value in fixtures or diagnostics.

Collection ordering within a page must be deterministic before hashing or batch emission (sort by `propertyDetailId` ascending unless the source defines a stronger stable order).

### Property type


| Source evidence                             | Model                   |
| ------------------------------------------- | ----------------------- |
| `propertySubType` contains Flat / Apartment | `RESIDENTIAL_APARTMENT` |
| Individual House / house / villa / bungalow | `RESIDENTIAL_HOUSE`     |
| Plot / land                                 | `LAND_PLOT`             |
| commercial                                  | `COMMERCIAL`            |
| industrial                                  | `INDUSTRIAL`            |
| agricultural / farm                         | `AGRICULTURAL`          |
| otherwise                                   | `OTHER`                 |


`propertyType=Residential` alone is not enough. Use subtype.

### Area unit


| Source `measurementAbb`   | Internal model | v1 wire (#12)                  |
| ------------------------- | -------------- | ------------------------------ |
| `sq feet` / `square feet` | `SQFT`         | `SQ_FT`                        |
| `sq meter`                | `SQM`          | confirm against v1 enum in #12 |
| `acres`                   | `ACRE`         | `ACRE`                         |
| `sq yard`                 | no enum        | product decision (Q5)          |


Area must contain both value and unit. Do not convert. If the unit cannot be mapped, omit normalized area and keep raw text.

### Money and dates

- Listing prices are INR amounts with no currency field.
- `propertyPrice` is a number; `auctionPrice` may be a string such as `"6300000.00000"`.
- Parse money with a decimal type for #12. Do not serialize Python floats. Wire form: `{ "amount": "6300000.00", "currency": "INR" }`.
- Dates are already UTC ISO-8601 (`...Z`). Keep calendar-only `YYYY-MM-DD` only where the v1 schema allows it. Do not guess timezone.
- `emdStartTime` / `emdEndTime` are EMD **window** timestamps, not EMD amount.

### Auction status


| Source                     | Observed                                                               |
| -------------------------- | ---------------------------------------------------------------------- |
| `isAuctionAvailable=false` | `auctionId`, times, `auctionStatus` all null (9 of 10)                 |
| `isAuctionAvailable=true`  | `auctionId` set, `auctionStatus=1`, start/end/EMD window set (1 of 10) |


Do not map `1` to v1 `SCHEDULED` until product confirms (Q2). Preserve the raw code.

### Source documents (#5 scope only)

Issue #5 only **identifies** document sources and stable image ids. Download, OCR, size limits, and document lifecycle are **#19**, not this contract.


| What #5 requires    | Source                          | Contract for now                                                                        |
| ------------------- | ------------------------------- | --------------------------------------------------------------------------------------- |
| Listing images      | `photos[]` in listing `_source` | Record absolute URL; image id `{propertyDetailId}:{fileId}`; optional `images` on model |
| Legal / notice docs | detail API `propertyDocuments`  | **Unobserved** — not in listing payload; no mapping or stable id in #5                  |


Do not download files or run OCR in #5.

## 10. Missing, unstable, and source limits


| Item               | Status                                                                                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EMD amount         | Not present in listing `_source`. Only EMD start/end times when an auction exists.                                                                         |
| Currency code      | Not present. Operational default is INR at serialization time.                                                                                             |
| Coordinates        | Not present.                                                                                                                                               |
| `locality`         | Unstable as address: `RESIDENTIAL` in 3/10, null in 1/10. Prefer `propertyTitle`.                                                                          |
| `area=0`           | Sent as zero when unknown (6/10). Treat as missing.                                                                                                        |
| `builtUpArea`      | Used by flats when `area=0` (4/10). Publishable-area decision is Q4.                                                                                       |
| Auction fields     | Absent unless `isAuctionAvailable=true`. A listing without `auctionId` is still a valid source listing.                                                    |
| `photos[]`         | CDN URLs in listing `_source`. Capture URL + `{propertyDetailId}:{fileId}` only (#5).                                                                      |
| Legal documents    | Not in listing payload; `propertyDocuments` on detail API unobserved — open question 10.                                                                   |
| `bankName` filter  | Unreliable. Scope must use IDs.                                                                                                                            |
| Personal data      | `ownerName`, `borrowerName`, `borrowerAddress`, `inspectionMobileNo` appear in source. Redact before committing fixtures.                                  |
| Current POC mapper | Uses `locality` first for `line1`, so three launch records currently map `line1=RESIDENTIAL`. Later parser issues must follow the line1 rule in section 9. |


## 11. Validation against 10 launch-scope records

Filters: `cityId=3974` (Bengaluru), `bankId=11` (Union Bank of India). All 10 matched both filters. Required identity/bank/city/state/line1 evidence was present on all 10. `emd_amount` is `None` on all 10. `currency` is not in source. `source_name` is `BAANKNET`. `source_url` is `https://baanknet.com/property-detail/{propertyDetailId}`.

Mapped `AuctionSubmission` (contract rules, not current POC `locality`-first mapper):


| `external_id` | `external_property_id` | `property_type`         | mapped `line1`                                     | city / state / pin             | `reserve_price` | area                                     | auction                                                                                   | `emd_amount` |
| ------------- | ---------------------- | ----------------------- | -------------------------------------------------- | ------------------------------ | --------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------- | ------------ |
| `293890`      | `UBINBLRBLE5660`       | `LAND_PLOT`             | `propertyTitle` (locality was `RESIDENTIAL`)       | Bengaluru / Karnataka / 560036 | 25800000        | missing                                  | none                                                                                      | `None`       |
| `293156`      | `UBINBLRBLS3654`       | `LAND_PLOT`             | `UTTARAHALLI`                                      | Bengaluru / Karnataka / 560098 | 6300000         | 1000 `SQFT`                              | `auctionId=339016`; 2026-09-10T06:30:00Z–11:30:00Z; EMD ends 06:30:00Z; `auctionStatus=1` | `None`       |
| `291832`      | `UBINBLRARB08234`      | `RESIDENTIAL_APARTMENT` | `BM Mangolia Park Hagadur Village Whitefield`      | Bengaluru / Karnataka / 560037 | 6879000         | `area=0`, `builtUpArea=1245` `SQFT` (Q4) | none                                                                                      | `None`       |
| `291810`      | `UBINBLRARB28988`      | `RESIDENTIAL_APARTMENT` | `Kachanayakanahalli Chandapura`                    | Bengaluru / Karnataka / 560105 | 3518000         | `area=0`, `builtUpArea=827` `SQFT` (Q4)  | none                                                                                      | `None`       |
| `291800`      | `UBINBLRARB18790`      | `RESIDENTIAL_HOUSE`     | `Agrahara Dasarahalli Magadi Road Bangalore`       | Bengaluru / Karnataka / 560079 | 7320000         | 750 `SQFT`                               | none                                                                                      | `None`       |
| `290263`      | `UBINBLRBLE1772`       | `RESIDENTIAL_HOUSE`     | `propertyTitle` (locality was `RESIDENTIAL`)       | Bengaluru / Karnataka / 560036 | 6400000         | 3240 `SQFT`                              | none                                                                                      | `None`       |
| `290248`      | `UBINBLRBLE2577B`      | `RESIDENTIAL_HOUSE`     | `propertyTitle` (locality was `RESIDENTIAL`)       | Bengaluru / Karnataka / 560068 | 12500000        | 2493 `SQFT`                              | none                                                                                      | `None`       |
| `289387`      | `UBINBLRARB54451`      | `RESIDENTIAL_APARTMENT` | `Vasanthapura Village Utharahalli Hobli Bangalore` | Bengaluru / Karnataka / 560061 | 11432000        | `area=0`, `builtUpArea=1800` `SQFT` (Q4) | none                                                                                      | `None`       |
| `289371`      | `UBINBLRARB84819`      | `RESIDENTIAL_APARTMENT` | `Chikka Banaswadi Main Road Benniganahalli`        | Bengaluru / Karnataka / 560043 | 6500000         | `area=0`, `builtUpArea=1640` `SQFT` (Q4) | none                                                                                      | `None`       |
| `289007`      | `UBINBLRBLN4900`       | `RESIDENTIAL_HOUSE`     | `propertyTitle` (locality null)                    | Bengaluru / Karnataka / 560056 | 4109750         | missing                                  | none                                                                                      | `None`       |


Coverage: 4 flats, 4 houses, 2 plots; 1 scheduled auction and 9 listings without auction; 5 usable plot/house areas, 4 built-up-only flats, 2 with no area; 3 weak `locality` values.

Raw `propertyTitle` text for the three `RESIDENTIAL` / null locality rows must be preserved in fixtures; do not shorten it in parser tests.

## 12. Fixtures to capture (issue #4 — do after #5)

Do not treat live-only observation as the contract. **Issue order:** finish this wiki (#5), then implement #4.

#4 must commit redacted fixtures under the scraper repo (for example `tests/fixtures/baanknet/`) before parsers or CI depend on these shapes. Live `baank_net_properties.json` is evidence only and must not be the sole contract source.


| Fixture                                                                    | Why                    |
| -------------------------------------------------------------------------- | ---------------------- |
| Launch-scope listing envelope, page 1, `limit=10`, capture date 2026-08-18 | normal path            |
| The 10 `_source` records above                                             | field mapping          |
| Last short page (`page=20`, 4 hits)                                        | pagination edge        |
| Empty past-the-end page (`page=21`)                                        | termination            |
| Record with `isAuctionAvailable=true` (293156)                             | auction/optional dates |
| Record with `area=0` and no unit (293890, 289007)                          | missing optional area  |
| Record with `locality=RESIDENTIAL` (293890)                                | line1 transform        |
| Duplicate `propertyDetailId` in one page                                   | same-run dedupe        |
| Listing missing `bankName` or `propertyDetailId`                           | reject rules           |


Redact `ownerName`, `borrowerName`, `borrowerAddress`, `inspectionMobileNo`, cookies, and tokens. Record source URL pattern and capture date in the fixture notes.

## 13. Questions for Auctra backend / product team

These are **cross-team contract decisions**. BAANKNET-specific raw values (for example `auctionStatus=1`) are not Auctra enums. The API only knows what the scraper sends on the v1 wire (`auction.status`: `SCHEDULED` / `OPEN` / `CLOSED` / `CANCELLED`) or what the backend derives later. **Do not guess in scraper code until answered.**

| # | Question for backend / product | Why the scraper team needs an answer | BAANKNET evidence today |
| --- | --- | --- | --- |
| 1 | Is v1 ingestion acceptable **without EMD amount** when listing `_source` has no `emdAmount` (only `emdStartTime` / `emdEndTime`)? | Scraper cannot fabricate `emd_amount`. | EMD amount absent in listing payload |
| 2 | **`auctionStatus` mapping:** BAANKNET sends numeric `auctionStatus` (e.g. `1`) plus `isAuctionAvailable` and auction timestamps. What does `1` mean on BAANKNET? Should the **scraper** map to v1 `auction.status`, or should the scraper send raw source status + timestamps and let the **API derive** `SCHEDULED` / `OPEN` / `CLOSED` / `CANCELLED`? | Auctra v1 uses canonical enums; BAANKNET uses its own codes. Mapping `1` → `SCHEDULED` without a decision would be a guess. | 1 of 10 sample records has `auctionStatus=1`; BAANKNET does not publish code meanings |
| 3 | Should listings **without `auctionId`** be ingested as valid source listings (null auction event), or skipped until an auction is scheduled? | 9 of 10 launch records have no auction fields. | `isAuctionAvailable=false`, `auctionId=null` |
| 4 | When `area=0` but `builtUpArea>0`, is built-up area the publishable area for v1? | Flats often have `area=0`, `builtUpArea=1245`. | 4 of 10 records |
| 5 | How should **`sq yard`** be handled when it is not in the v1 area enum? New enum, documented conversion, or omit normalized area? | `measurementAbb` can include unmappable units. | Not in current 10-record set |
| 6 | Confirm v1 wire mapping: internal `SQFT` → wire `SQ_FT` (and other area units). | Serializer contract (#12). | `sq feet` in sample |
| 7 | Confirm required address **`line1`**: prefer `propertyTitle` over type-token `locality` (e.g. `RESIDENTIAL`)? | 3 of 10 records have weak `locality`. | Observed in sample |
| 8 | Should detail-API **`bankPropertyId`** be stored as another property identifier, or ignored? | Seen on `GET /detail/{id}`; not in listing `_source`. | Not in listing payload |
| 9 | May the scraper attach **`currency: INR`** at serialization when BAANKNET sends no currency code? | All observed prices are INR; source has no currency field. | No `currency` in payload |
| 10 | For legal documents on detail API **`propertyDocuments`**: which field is the stable document identifier? | Listing payload has no legal docs; schema unobserved. | Deferred to #4 fixture |

**Interim rule for Q2 (until backend answers):** preserve raw `auctionStatus` and `isAuctionAvailable` in fixtures/diagnostics; do **not** set v1 `auction.status` from `1` without an approved mapping table.

Launch-scope ID override is decided in section 3. Current POC Settings/env names: `BAANK_NET_CITY_ID`, `BAANK_NET_CITY_NAME`, `BAANK_NET_BANK_ID`, `BAANK_NET_BANK_NAME`, `BAANK_NET_PAGE`, `BAANK_NET_LIMIT`.


| #5 requirement                                                         | Section |
| ---------------------------------------------------------------------- | ------- |
| Entry points, filters, pagination, listing links, detail flow          | 2, 4    |
| Launch scope + config override + exclusions                            | 3, 3.1  |
| Stable ids: listing, property, auction, document                       | 7       |
| Field map: currency, area, dates, location, reserve, EMD, status, URLs | 9       |
| Missing / unstable / limitations                                       | 10      |
| Pagination termination                                                 | 4       |
| 10 records validate mapping                                            | 11      |
| Open questions separate                                                | 13      |
| Same-run dedupe + fallback fingerprint + change hashes                 | 7, 8    |
| POC vs complete crawl documented                                       | 3.1     |
| Fixtures delegated to #4                                               | 12      |


**Repository copy:** this file (`docs/BAANKNET_SOURCE_CONTRACT.md`) satisfies the #5 acceptance criterion for repository documentation. Keep in sync with the GitLab wiki page when the contract changes. **#4** commits the fixtures in section 12.