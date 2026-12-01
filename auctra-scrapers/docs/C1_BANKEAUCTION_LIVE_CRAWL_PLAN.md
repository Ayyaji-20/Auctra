# C1 live crawl plan

Status: implementation plan, for review (Anusha). Field meanings and permission stay in [C1_BANKEAUCTION_SOURCE.md](C1_BANKEAUCTION_SOURCE.md).

> **Permission:** approved by Baliga on 17 Oct 2026 (see [Access and permission](C1_BANKEAUCTION_SOURCE.md#access-and-permission)). Development runs stay capped (`tools/sample_c1_bankeauction.py`, at most 25 listings). Production enablement and full crawls need a separately agreed rollout.

Source: [https://www.bankeauctions.com/](https://www.bankeauctions.com/) (C1 India). Logic checked on 16 Oct 2026.

This plan covers **live auctions only**. The homepage totals (about 86,000) are hardcoded HTML. Historical detail pages (product IDs 1 through 242,220) are out of scope; see section 9.

## What this crawl collects

One live auction becomes one Auctra record.

| Step | Call | What it gives us |
| --- | --- | --- |
| 1. Discover | `POST /home/liveAuctionDatatable//` | Every live auction, split by reserve price so the 1,000-row cap does not hide the tail |
| 2. Detail | `GET /property/detail/{productID}` | Auction start and end, inspection, branch, the NIT link |
| 3. Submit | Existing ingestion batch | `AuctionSubmission` with `recordKey` `C1BANKEAUCTION:{event number}` and the NIT link as a document reference |

The NIT sale notice is **not downloaded**: see section 5. Annexure PDFs are blank bidder forms. There are no property photos. The bank logo on the listing row is not stored.

## Flow

```mermaid
flowchart TD
  start[Start live run] --> total["POST listing, no price filter<br/>read T"]
  total --> bands["Probe the fixed price bands<br/>(first page of each)"]
  bands --> fits{band count at most 1000?}
  fits -->|yes| leaf[Leaf: keep its first page rows]
  fits -->|no| stuck{lo equals hi?}
  stuck -->|no| cut["Cut in paise<br/>left lo..mid, right mid+1..hi"]
  cut --> fits
  stuck -->|yes| partial1[Log the price, mark the run incomplete]
  leaf --> sum{sum of leaf counts equals T?}
  sum -->|no| partial2[Mark the run incomplete, keep going]
  sum -->|yes| page
  partial2 --> page["Page each leaf<br/>offset 10, 20 … while offset less than count"]
  page --> check{unique IDs equal leaf count?}
  check -->|no| repage[Re-page the leaf once, then mark incomplete if still short]
  check -->|yes| row[Dedupe by event number]
  repage --> row
  row --> detail["GET /property/detail/productID"]
  detail --> submit[Map and add to the ingestion batch]
```

One auction, after its listing row is in hand:

```mermaid
flowchart LR
  row[Listing row] --> detail[Detail HTML]
  detail --> ok{Event No. equals a.id?}
  ok -->|no| drop[Drop and log]
  ok -->|yes| fields[Auction dates, branch, description]
  ok -->|yes| link[NIT href]
  fields --> record[C1 record]
  link -->|download, extract PDFs| record
```

## 1. Listing API

```http
POST https://www.bankeauctions.com/home/liveAuctionDatatable//?reservePriceMinRange=0&reservePriceMaxRange=10000000000000&state=null&propertytype=null&property_sub_type=null&tmpAct=0&search_input=&city_name=&bank_id=Organisation%2FBank%20Name&budget_search=Budget
Content-Type: application/x-www-form-urlencoded

sEcho=1&iColumns=15&iDisplayStart=0&iDisplayLength=10
```

No cookie and no token. The response `Content-Type` is `text/html`; the body is JSON. Parse it as JSON.

Rules that every call follows:

| Rule | Why |
| --- | --- |
| `tmpAct=0` | `tmpAct=1` ignores the offset and always returns page 1 |
| Explicit `reservePriceMaxRange` | Always send a number. An empty maximum returns 0 results |
| `iDisplayLength=10` | The server ignores other sizes and still returns 10 rows |
| `iDisplayStart` of 0, 10, 20 … 1000 | These offsets are real pages |
| `iDisplayStart` of 1010 or more | The server returns page 1 again, with HTTP 200 |
| Stop when `offset >= count` | A page past the end is also page 1, not an empty page |

`count` is `iTotalDisplayRecords` on the first page of that filter. Later pages of the same filter are not used to re-read the count.

### Columns

Rows are arrays. Map them with `sColumns`, and fail the page if an expected name is missing.

| `sColumns` name | Use |
| --- | --- |
| `a.id` | Event number. This is `recordKey` `C1BANKEAUCTION:{id}` and the dedupe key |
| `a.productID` | Property ID. This is the detail URL |
| `b.name` | Bank |
| `pro.product_description` | Full description. The website clips this to 80 characters; the JSON does not |
| `city_name` | City |
| `bid_last_date` | Offer-submission date only. Not the auction date |
| `a.reserve_price` | Reserve, plain rupees |
| `a.emd_amt` | EMD, plain rupees |
| `UPPER(a.event_type)` | Legal basis, such as `SARFAESI` |
| `drt_name` | DRT. `--` means none |
| `cat_name` | Category |
| `scat_name` | Subcategory, mapped to our property type |
| `b.logopath` | Bank logo. Do not store it as a photo |

## 2. Price split

The live total on 16 Oct 2026 moved between 1,268 and 1,293 during the day. A straight pager can see about 1,010 of those rows. The split exists so the rest are reachable, including when the live set later grows past a few thousand.

Property type also added up to the live total that afternoon, and the largest type (Land) had 486 rows. But a type ID cannot be halved: once one type passes 1,000, its rows past offset 1,000 repeat page 1. A price range can be halved down to one paisa, so the crawl partitions by price.

### Bounds

Work in integer paise, so two slices can never share a price or skip one.

| Rupees on the wire | Paise inside the crawler |
| --- | --- |
| `0` | `0` |
| `2000000` | `200000000` |
| `2000000.01` | `200000001` |
| `4184460.50` | `418446050` |

```text
rupees_to_paise("4184460.50") = 418446050
format_rupees(200000001)      = "2000000.01"
```

### Starting bands

Bisecting from ₹10,00,00,00,00,000 wastes about 20 probe requests on empty upper halves before reaching realistic prices. Start from fixed bands instead, and bisect only a band that is over 1,000:

| Band | `reservePriceMinRange` | `reservePriceMaxRange` |
| --- | --- | --- |
| up to ₹10 L | `0` | `1000000` |
| ₹10 L – ₹25 L | `1000000.01` | `2500000` |
| ₹25 L – ₹50 L | `2500000.01` | `5000000` |
| ₹50 L – ₹1 Cr | `5000000.01` | `10000000` |
| ₹1 Cr – ₹5 Cr | `10000000.01` | `50000000` |
| ₹5 Cr and above | `50000000.01` | `10000000000000` |

The bands are contiguous in paise, and together they cover `0` to `10000000000000`, the same as the wide range. They are configuration, not logic: change them freely, and the sum check below still proves coverage.

### Algorithm

```text
MAX_PAGE = 1000

split(lo_paise, hi_paise):
    first = first_page(lo_paise, hi_paise)          # offset 0
    if first.count <= MAX_PAGE:
        return [leaf(lo_paise, hi_paise, first.count, first.rows)]
    if lo_paise == hi_paise:
        log("more than 1000 auctions at one price", lo_paise, first.count)
        mark_incomplete()
        return [leaf(lo_paise, hi_paise, first.count, first.rows, capped=True)]
    mid = (lo_paise + hi_paise) // 2
    return split(lo_paise, mid) + split(mid + 1, hi_paise)
```

`first_page` is the POST above with `iDisplayStart=0` and the two price params set from `lo_paise` and `hi_paise`. Both bounds are inclusive. **Its rows are kept**: the probe is the leaf's offset-0 page, so paging starts at offset 10.

A capped leaf (more than 1,000 at one exact price) is paged up to offset 1000 and the rest is reported missing. Splitting it further by state or bank is not built until it is actually seen.

### Coverage check

Read **T** (no price filter) immediately before probing the bands, so both are measured at nearly the same moment.

```text
if sum(leaf.count) != T:
    mark the run incomplete
```

Do **not** loop trying to make them equal. The live total moves during the day; a mismatch is reported, not retried.

Also check that the widest range matches T once: `count(0 … 10000000000000)` should equal T. If it is smaller even when read back to back, raise the top band's maximum ×10, at most 3 times. If the count still doesn't change, the difference is data churn, not the bound: continue and let the sum check report it.

### Worked example

On 16 Oct 2026, T = 1,272. The measured cut at ₹20,00,000:

| Call | `reservePriceMinRange` | `reservePriceMaxRange` | Count |
| --- | --- | --- | --- |
| Wide | `0` | `10000000000000` | 1,272 |
| Left | `0` | `2000000` | 587 |
| Right | `2000000.01` | `10000000000000` | 685 |

587 + 685 = 1,272. The two ranges don't share ₹20,00,000.00; the next paisa starts the right range.

Paging the left leaf, where `count = 587`:

| `iDisplayStart` | Rows | Continue? |
| --- | --- | --- |
| 0 | 10 | already fetched by the probe |
| 10 | 10 | 10 < 587 |
| … | … | … |
| 580 | 7 | 580 < 587 |
| 590 | do not call | 590 >= 587 |

### Paging guards

1. **Wrap guard:** if a page's **whole set** of event numbers equals page 1's set, the offset wrapped back to page 1. Stop that leaf and mark the run incomplete. A single event number seen twice is not a wrap: when a listing is removed mid-paging, rows shift by one. De-duplicate it and continue.
2. **Leaf count check:** after paging a leaf, compare the number of unique event numbers collected with `leaf.count`. If it's short, re-page the leaf once. If it's still short, mark the run incomplete. The missed listings are picked up next run.

De-duplicate event numbers across leaves as well. A listing can move between prices if it's edited during the run.

## 3. One price with more than 1,000 auctions

Not handled beyond the cap in section 2: log the price and count, page what's reachable, and mark the run incomplete. If it is ever seen, split that price further by `state` (IDs from the homepage `#state` select). Note that `state=null` means all states, and one live auction has been seen with no state.

## 4. Detail API

The listing row has no auction start, auction end, inspection window, branch, or document link.

```http
GET https://www.bankeauctions.com/property/detail/{productID}
```

Example: `GET /property/detail/240756` is event 241942.

Parse every `.detl-left` / `.detl-right` pair into a label → value map. Strip the trailing ` :`.

`Immovable` and `Immovable and Movable` are mapped as `PROPERTY`. Purely `Movable` listings (vehicles were seen on 17 Oct) are kept as `VEHICLE` or `MACHINERY`.

Accept the page only when the `Event No.` value equals the listing row's `a.id`. An unknown product on this URL still returns **HTTP 200**, with a blank event number and auction time `01 Jan 1970 05:30`. Drop that page and log it.

`GET /{category}-{subCategory}-{city}-{productID}` returns the same fields, and a real HTTP 404 for an unknown ID. Either URL can be fetched. But **`sourceUrl` is always the canonical slug URL**: it's the page's own `rel="canonical"`, and the link a steward opens from the review screen. Build it the way the site does: lowercase, spaces → `-`, brackets removed from the city, and the site's spelling kept (e.g. `commerical`). Only the trailing `productID` actually matters to the server.

| Detail label | Record field |
| --- | --- |
| Event No. | Must match `a.id` |
| Event Type | `legal_action` |
| Event Bank/Organisation Name | `bank_name` |
| Event Branch | `bank_branch` |
| Property Category | `asset_class` |
| Property Sub Category | `property.property_type` via the mapping table |
| Property Description | `property.description` |
| Reserve Price | Prefer the listing's plain number |
| EMD Amount | Prefer the listing's plain number |
| Offer Submission Last Date | `emd_deadline_at` |
| Date of Inspection (From) / (To) | `inspection_at` / `inspection_ends_at` |
| Auction Start Date and Time | `auction_start_at` |
| Auction End Date and Time | `auction_end_at` |
| View NIT Documents | the zip href, kept as a reference (section 5) |

`Not available`, `--`, empty and `null` become empty. Dates such as `19 Oct 2026 10:30` are India time, stored in UTC (`2026-10-19T05:00:00Z`).

A multi-lot event stays one record. Event 241347 has 45 lots inside the description and one reserve price. The description is stored as written.

`Borrower's Name` is mapped to `borrower_name` (decided). The NIT reference and tender title repeat it and are not mapped. All three are personal data: keep fixtures sanitised.

**`observedAt` is stamped per record, when its detail page is fetched**, not once at the start of the run. A run takes hours; a run-start stamp makes every record look as old as the run.

## 5. NIT sale notice: download and extract (approved)

The NIT zip (`/public/uploads/event_auction/{hash}.zip`) is the auction's official sale notice.

**Access.** Requested on its own, the server answers HTTP 200 with `Invalid: Unauthorize Access`. It serves the file only with the auction's detail page as `Referer`, which is what a browser click sends. **Baliga approved sending that `Referer` for NIT downloads on 21 Oct 2026.** It is used for NIT zips only, nowhere else.

**What the zips contain** (two sampled on 21 Oct):
- 3–4 MB each, all files PDFs, each well under Auctra's 25 MB document limit;
- several PDFs per zip: the sale notice, newspaper pages where it was published, and corrigenda (later corrections);
- one zip can be shared by several auctions (e.g. a multi-district sale), so upload must de-duplicate. The asset uploader already reuses files by checksum;
- the images inside are scanned pages, not property photos.

**How it is handled:**
1. `C1Scraper.fetch_notice(zip_url, product_id)`: download at detail pacing, with the detail page as `Referer`, capped at 50 MB.
2. `documents.extract_notice_pdfs(bytes)`: accept it only if it's really a zip (starts with `PK`); limit it to 50 files and 200 MB uncompressed (zip-bomb guard); keep only real PDFs (`%PDF`) of at most 25 MB; drop folder paths from member names; list every skipped file with its reason.
3. **Upload (with the worker step):** each PDF becomes a `NOTICE` document uploaded through the shared `RecordAssetUploader`. Done with Option A (approved by Anusha): the public `RecordAssetUploader.store_document_bytes` plus C1's `assets.upload_assets`. See `C1_NIT_UPLOAD_OPTIONS.md`. Uploading needs the live API, so it doesn't happen in the local `run` command.
4. If the download or extraction fails, keep the NIT link as a `NOTICE` reference and still submit the auction.

Skip these, even though they appear in the same section:

| Link | Reason |
| --- | --- |
| Annexure 2 / Annexure 3 PDFs | Blank bidder forms |
| "Documents to be Submitted" | A text list (PAN, declaration), not a file |
| Bank logo | Not a property photo |

## 6. Record we submit

| Field | Value |
| --- | --- |
| `recordKey` | `C1BANKEAUCTION:{event number}` |
| `sourceRecordId` | event number (`a.id`) |
| `sourcePropertyId` | `a.productID` |
| `sourceUrl` | the canonical slug URL, e.g. `https://www.bankeauctions.com/immovable-commerical-bhavnagar-240756` |
| `identity.strategy` | `SOURCE_ID` |
| `observedAt` | when this auction's detail page was fetched |
| Reserve and EMD | Listing numbers, INR |
| Auction times | Detail page, converted from IST |
| `documents` | The NIT's PDFs as uploaded `NOTICE` documents (worker); the NIT link as a reference in the local `run`; when the download fails in the worker, the notices are left out and a warning is logged |

Page position is never part of the identity.

## 7. Run order

The price tree decides coverage. Records can be submitted leaf by leaf; they don't have to wait for the last leaf. The run is complete only when the leaf counts sum to T, no leaf was capped or wrapped, and every leaf's unique count matched.

```text
read T
probe the bands, splitting any band over 1000 (keep each probe's rows)
for each leaf:
    page offsets 10, 20 … while offset < leaf.count
    check the leaf's unique count; re-page once if short
    for each new event number:
        GET detail, check Event No.
        map (observedAt = now)
        add to the ingestion batch
if sum(leaf.count) != T, or any leaf was capped, wrapped or short:
    finish the run as incomplete
else:
    finish the run as complete
```

Resume stores each finished leaf as `(lo_paise, hi_paise, count)`, plus the set of event numbers already submitted. A resumed run doesn't split a finished leaf again. It still re-reads T at the start. If the new T doesn't match the stored leaf sum, the unfinished part of the tree is split again, and the run can end incomplete.

Pacing, from the source contract: at least 10 seconds between listing pages and 5 seconds between detail pages. On 429 or 5xx, retry with a bound. On 403, stop the run.

At that pace, about 1,300 live auctions come to roughly 130 listing pages plus a few band probes, and one detail page per auction: about 2 hours.

## 8. Code to add

Under `scrapers/sources/c1_bankeauction/`. The ingestion batch, serializer, identity and hashes are shared, as for BAANKNET.

| Piece | Responsibility |
| --- | --- |
| `listing.py` | Build the POST, parse JSON even when the header says HTML, read columns by name |
| `price_split.py` | Paise conversion, bands, bisecting, the cap, the sum check |
| `paging.py` | Leaf paging from offset 10, wrap guard, unique-count check |
| `detail.py` | Fetch the detail page, build the label map, reject a mismatched or blank event number |
| `urls.py` | Canonical slug URL from category, subcategory, city and productID |
| `mapping/record.py` | Listing + detail → `AuctionSubmission`, with the NIT as a reference |
| `discovery/walk.py` | Run order in section 7, checkpointing finished leaves |

Needs agreement with Anusha before coding:

- Form-encoded POST: done in the shared client (`form_data=`).
- Runtime wiring (decided): shared `run_daemon_loop` and `PropertyWorkerLoop` / `WorkerSessionRegistry`; C1 glue follows `baank_net/daemon.py` and `worker.py`, and registers `run`, `daemon` and `worker` in `scrapers/registry.py`.

Tests use the fixtures already in `tests/fixtures/c1_bankeauction/`:

| Fixture | Proves |
| --- | --- |
| `listing_page.json` | Column names, 10 rows, multi-lot description |
| `listing_state_small.json` | A one-page slice |
| `detail_normal.html` | Full label set and the NIT href |
| `detail_multi_lot.html` | Many lots, one record |
| `detail_not_found.html` | The 404 page |

Also:

| Fixture | Proves |
| --- | --- |
| `detail_property_not_found.html` | `/property/detail/{unknown}` is HTTP 200 with a blank page, and is rejected |
| `listing_wide_page1.json` + `listing_past_end.json` | Offset 1010 returns page 1, and the wrap guard catches it. Also vehicle rows, which are skipped |

Price-split tests are pure. Given a fake `first_page(lo, hi) -> count`, check that:

- the leaves sum to T;
- no leaf is over 1,000 unless it's a single price (and then the run is incomplete);
- the bands never overlap or leave a gap in paise.

## 9. Out of scope

| Item | Reason |
| --- | --- |
| Product IDs 1 … 242,220 | History has no listing API, and walking every ID is a mass crawl that needs separate permission |
| Walking all 126 property types | Correct today, but stops scaling when one type exceeds 1,000 |
| Splitting one exact price by state or bank | Not seen; build it only if the cap is ever hit |
| Unzipping the NIT | Depends on downloading it first |
| Annexures, bank logos, Participate / login | Not auction or property data |
| `search_input` | A search term still returned the full live total in testing |
