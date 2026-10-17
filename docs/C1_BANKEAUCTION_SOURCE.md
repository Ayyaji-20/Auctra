# C1 / Bankeauctions source contract

Status: draft for review (Anusha). Automated collection **approved by Baliga on 17 Oct 2026**. See [Access and permission](#access-and-permission).

Source: https://www.bankeauctions.com/ (operated by C1 India). Checked manually on 16 Oct 2026.

## Summary

- **Listing:** public JSON, served by a DataTables endpoint. It returns 10 rows per page, and offsets above 1000 cannot be reached.
- **Detail:** a public HTML page per property, with regular label/value markup.
- **Documents:** the sale notice (NIT) download is refused outside the site's own flow, so only links are kept. Bidder annexure PDFs are public.
- **Access:** no login, CAPTCHA, robots.txt or rate-limit headers were found. "Participate" (bidding) needs a login, which is out of scope.

## Access and permission

| Check | Result |
|---|---|
| robots.txt | None. `https://www.bankeauctions.com/robots.txt` returns HTTP 404, with and without `www`. No crawl rules are declared. |
| Terms of Use / Privacy Policy | No mention of scraping, automated access, crawling, copying, reproduction or commercial reuse. They neither allow nor forbid it. |
| Login | Not needed for the listing, detail pages or annexure PDFs. Needed only to bid ("Participate"). |
| CAPTCHA / bot protection | None seen. The response header is `Server: Web`, with no Cloudflare headers. |
| Rate-limit headers | None (`Retry-After` / `X-RateLimit-*` absent). |
| Session cookie | `my_session` is set on every response. It is not needed: every request works without it. |
| **Decision** | **Approved by Baliga, 17 Oct 2026:** collecting auction data from bankeauctions.com is allowed. Production enablement and full-site crawling still follow a separately agreed rollout. |

The bidder guide (page 7) describes viewing events and documents without login. That does not establish permission for automated collection.

## Listing endpoint

```
POST https://www.bankeauctions.com/home/liveAuctionDatatable//?<filters>
Content-Type: application/x-www-form-urlencoded
```

There are no required headers: it also works without `X-Requested-With`, and without a cookie or token. The JSON response comes with `Content-Type: text/html`, so parse the body as JSON regardless of the header.

### Filters (query string)

| Param | Values | Notes |
|---|---|---|
| `tmpAct` | **always `0`** | `1` is the page's first-load mode: it ignores the offset and always returns page 1. |
| `state` | `null` (all) or a state ID `1`–`36` | IDs come from the homepage `#state` select, e.g. `1` Andhra Pradesh, `36` Andaman and Nicobar. |
| `city_name` | free text or empty | e.g. `Pali` |
| `bank_id` | `Organisation/Bank Name` (all) or a numeric ID | IDs come from the homepage `#bank_id` select (331 banks). |
| `propertytype`, `property_sub_type` | `null` (all) or a numeric ID | IDs come from the homepage selects. |
| `reservePriceMinRange`, `reservePriceMaxRange` | rupees, inclusive | An empty max returns 0 results; always send a large explicit max. Used to split the crawl (see Coverage) |
| `search_input`, `budget_search` | empty / `Budget` | These are form placeholders, meaning "all". |

### Paging (form body)

| Param | Behaviour |
|---|---|
| `iDisplayStart` | Offset 0, 10, 20…, and works only **up to 1000**. A larger offset silently returns page 1. |
| `iDisplayLength` | Ignored: the page size is always **10**. |
| `iSortCol_0`, `sSortDir_0` | Ignored: the server decides the order. |
| `sEcho`, `iColumns` | Echo and column count. A minimal body is enough. |

Minimal body: `sEcho=1&iColumns=15&iDisplayStart=<offset>&iDisplayLength=10`

### Response

```json
{"sEcho":1,"iTotalRecords":"1268","iTotalDisplayRecords":"1268","aaData":[[...15 values...]],"sColumns":"b.logopath,a.id,..."}
```

Rows are **arrays**. Read them by the names in `sColumns`, not by fixed index, and fail loudly if an expected name is missing.

| `sColumns` name | Example | Meaning |
|---|---|---|
| `b.logopath` | `/public/uploads/bank/<hash>.jpg` | Bank logo, not a property photo |
| `a.id` | `241942` | **Event number** |
| `b.name` | HDB Financial Services Limited | Bank / organisation |
| `pro.product_description` | free text | Property description: address, area and boundaries, plus all lots for multi-lot events |
| `city_name` | Bhavnagar | City |
| `bid_last_date` | `16 Oct 2026` | Offer submission last date (date only). **Not** the auction date. |
| `a.reserve_price` | `4184460.00` | Reserve price, INR, a plain number |
| `a.emd_amt` | `418446.00` | EMD, INR |
| `UPPER(a.event_type)` | `SARFAESI`, `OTHERS` | Legal basis |
| `drt_name` | `--` | DRT name; `--` means none |
| `a.productID` | `240756` | **Property (product) ID**, used in the detail URL |
| `a.dsc_enabled` | `0` | Digital signature needed to bid; not used |
| `cat_name` | `Immovable`, `Immovable and Movable`, `Movable` | Category. `Movable` (vehicles) is skipped |
| `scat_name` | `Plot`, `Land`, `Commerical`, `Residential Plot`… | Sub category, mapped to our property type |
| `pro.prospect_number` | `0` / `null` | Shown only for IIFL; not used |

### Coverage: split by reserve price

On 16 Oct 2026 there were 1,268–1,272 live auctions. Unfiltered paging stops at offset 1000, so only about 1,010 are reachable that way.

**Price filter behaviour (tested):**
- `reservePriceMinRange` / `reservePriceMaxRange` are in rupees and both bounds are inclusive. An exact-price range (`4184460`–`4184460`) returns that one auction.
- Decimal bounds work, so `mid + 0.01` keeps ranges from overlapping.
- **An empty maximum returns 0 results.** Always send an explicit large maximum, e.g. `10000000000000`.
- `0–2000000` (587) + `2000000.01–10000000000000` (685) = 1,272, the full total.

**Crawl:**
1. Start with the range `0 … 10000000000000`. The first page's `iTotalDisplayRecords` is the slice's count, so it costs no extra request.
2. If the count is ≤ 1000, page it with `tmpAct=0`, offsets 0, 10, 20… while `offset < count`.
3. If the count is > 1000, split at the midpoint into `lo … mid` and `mid + 0.01 … hi`, and repeat.
4. If a range can't be split any more (`hi - lo < 1`) and is still over 1000, stop splitting and mark the run **incomplete**. That would mean more than 1000 auctions at one price.

**Checks:**
- **Coverage:** the slice totals must add up to the overall total; otherwise mark the run incomplete (listings changed during the crawl).
- **De-duplicate** by event number. Rows can shift between pages while paging.
- **Stop condition:** `offset >= count`. Never rely on an empty page: past the end, or past offset 1000, the server returns page 1 again.
- **Loop guard:** a page whose IDs repeat an earlier page's IDs stops that slice and marks the run incomplete.

Splitting by `state` (IDs 1–36) also works today: the largest state had 249. But one auction had no state, and a single state can't be split further, so price is the primary method.

## Detail page

```
GET https://www.bankeauctions.com/{category}-{subCategory}-{city}-{productID}
e.g. /immovable-commerical-bhavnagar-240756
```

- Only the trailing `productID` matters: `/x-y-z-240756` returns the same page. Build the canonical slug the way the site does (lowercase, spaces → `-`, brackets removed from the city), and keep the site's spelling, e.g. `commerical`.
- An unknown product returns a real **HTTP 404**.
- The page is public HTML of about 36 KB.

### Markup

Every field is a label/value pair inside a section:

```html
<div class="detl-heading">Auction Details</div>
<div class="row">
  <div class="... detl-left">Reserve Price :</div>
  <div class="... detl-right">41,84,460.00</div>
</div>
```

Parse every `.detl-left`/`.detl-right` pair into a `label → value` map, with the trailing ` :` stripped. The mapper then reads fields by label. A missing label means the field is unavailable.

### Fields

| Section | Label | Example | Our field |
|---|---|---|---|
| Event Details | Event Type | SARFAESI | `legal_action` |
| | Event No. | 241942 | `external_id` (check it matches the list's `a.id`) |
| | NIT Ref. No. | `<Bank> Vs <Borrower>` | not used; contains personal data |
| | Tender / Event Title | `<Bank> Vs <Borrower>` | not used; contains personal data |
| | Event Bank/Organisation Name | HDB Financial Services Limited | `bank_name` |
| | Event Branch | HDB Financial Services Limited, Lower Parel, Mumbai - BO | `bank_branch` |
| Property Details | Property Category | Immovable | `asset_class` |
| | Property Sub Category | Commerical | `property.property_type` (via mapping table) |
| | Property Description | free text | `property.description` |
| | Borrower's Name | a person's name | `property.borrower_name` (decided: keep). Personal data: keep fixtures sanitised |
| Auction Details | Reserve Price | 41,84,460.00 | `reserve_price` (prefer the list's plain number) |
| | Tender Fee, Price Bid, Bid Increment value, Auto Extension time, No. of Auto Extension, DSC Required | | not used |
| EMD Details | EMD Amount | 4,18,446.00 | `emd_amount` (prefer the list's plain number) |
| | EMD Deposit Bank Name / Account Number / IFSC | `DD` | not used |
| Important Dates | Press Release Date | 25 Sep 2026 00:00 | not used |
| | Date of Inspection of Property (From) / (To) | `Not available` | `inspection_at` / `inspection_ends_at` |
| | Offer (First Round Quote) Submission Last Date | 16 Oct 2026 16:00 | `emd_deadline_at` |
| | Offer (First Round Quote) Opening Date | 16 Oct 2026 16:05 | not used |
| | **Auction Start Date and Time** | 19 Oct 2026 10:30 | `auction_start_at` |
| | **Auction End Date and Time** | 19 Oct 2026 16:00 | `auction_end_at` |
| Auction Related Documents | View NIT Documents | `.zip` link | `DocumentRef`, link only (see below) |
| | Annexure 2 / Annexure 3 | `.pdf` links | bidder forms; not kept |

## Value formats

| Kind | Raw | Normalised |
|---|---|---|
| Money (list) | `4184460.00` | `4184460.0`, INR |
| Money (detail) | `41,84,460.00` | `4184460.0`, INR (Indian grouping) |
| Date and time | `19 Oct 2026 10:30` | IST, stored as UTC: `2026-10-19T05:00:00Z` |
| Date only (list) | `16 Oct 2026` | calendar date |
| Missing | `Not available`, `--`, empty, `null` | `None` |
| Area | inside the description only: `2320 Sq.ft.`, `215.61 Sq. Meters`, `7 Decimal`, `1H.41R` | Fill `area_value`/`area_unit` only when one value and unit are unambiguous; otherwise leave empty |
| State | inside the description only, sometimes | Prefer the state ID used for the crawl pass |

## Identity

- `external_id` = event number (`a.id`) → `record_key` `C1BANKEAUCTION:<eventNo>`.
- `external_property_id` = `productID`.
- `source_url` = the canonical detail URL.
- Page position is never identity.
- **Multi-lot events** are one row. For example, event 241347 has 45 lots listed only inside the description, with one reserve price. Keep them as **one record**, with the description as-is; splitting the free text into lots is out of scope.
- To watch: whether a re-auctioned property keeps its `productID` under a new event number.

## Documents

| Link | Result |
|---|---|
| NIT documents `/public/uploads/event_auction/<hash>.zip` | **HTTP 200 with the body `Invalid: Unauthorize Access`**: refused outside the site's own flow. Do not work around this. Keep the link as a `DocumentRef` reference, and don't download it. |
| Annexure PDFs `/public/uploads/bank/<hash>.pdf` | Public, real PDFs (~340 KB). These are blank bidder forms, so they're not kept. |
| Property photos | None found, only the bank logo. |

Error pages can come back with HTTP 200. Check content before trusting it: for example, a zip must start with `PK`, a PDF with `%PDF`, and a detail page must contain `Event No.`.

## Asset classes

- `Immovable`: property. Mapped as `PROPERTY`.
- `Immovable and Movable`, e.g. a factory with plant and machinery: mapped as `PROPERTY`, with the description kept (decided).
- **`Movable`** (seen on 17 Oct: `Vehicle`, e.g. a bus and a car): kept, as `VEHICLE` (or `MACHINERY` for plant and machinery). The original sub category stays in `sub_type`.

## Request behaviour

| Case | Behaviour |
|---|---|
| No cookie, curl user agent | Works |
| Browser user agent vs curl | Identical responses. We send an honest user agent of our own |
| Unknown detail ID | HTTP 404 |
| Offset > 1000 or past the end | Page 1 again (silently) |
| `tmpAct=1` | Always page 1 |

Pacing: no limits are published. Start conservatively, e.g. ≥ 10 s between list pages and ≥ 5 s between detail pages, with bounded retries on 429/5xx, and stop the run on 403.

## Open questions

1. **NIT documents** (Baliga): can we get them legitimately, or are links enough? Collection approval doesn't cover this; the files are refused outside the site's own page.
2. **Naming**: Anusha's notes say `c1` / `C1_SCRAPER_CREDENTIAL` / queue `c1-property-queue`; this work uses `c1_bankeauction` / `C1_BANKEAUCTION_SCRAPER_CREDENTIAL`. Confirm the name, source code and queue name.
3. **Branch** to base the work on (`staging-scrapers`?).
4. What does `tmpAct` mean beyond first-load mode? Is there an "upcoming"/other list besides `liveAuctionDatatable`?

### Decided (17 Oct 2026)

| Question | Decision |
|---|---|
| Borrower's name | Keep, as `borrower_name`, clamped to 500 characters (contract limit). Never used as a fallback for address line 1 (Anusha) |
| `Immovable and Movable` | Keep, as `PROPERTY` |
| `Movable` (purely movable) | **Keep**, as `VEHICLE` or `MACHINERY`, like BAANKNET's asset-kind classifier. Auctra doesn't drop inventory (Anusha) |
| `beautifulsoup4` | Not needed: the built-in `html.parser` handles the detail markup |
| Permission to collect | Approved by Baliga |
| Form-encoded POST | Added to the shared `HttpClient.post(form_data=...)` and `BaseScraper.fetch(form_data=...)` (Anusha) |
| Runtime wiring | Shared daemon loop (`scrapers.base.daemon.run_daemon_loop`) and worker engine (`scrapers.workers.loop.PropertyWorkerLoop`, `WorkerSessionRegistry`), with C1 glue in this source's folder following `baank_net/daemon.py` and `worker.py` (Anusha) |
| Backend source and credential | Yes: register source `C1 Bankeauction` (code `C1_BANKEAUCTION`) and a scraper credential, stored as `C1_BANKEAUCTION_SCRAPER_CREDENTIAL` |

## Fixtures (sanitised)

| File | Content |
|---|---|
| `tests/fixtures/c1_bankeauction/listing_page.json` | One list response (10 rows) |
| `tests/fixtures/c1_bankeauction/listing_state_small.json` | A small state's response, e.g. `state=11` (1 row) |
| `tests/fixtures/c1_bankeauction/detail_normal.html` | Detail page for product 240756 |
| `tests/fixtures/c1_bankeauction/detail_multi_lot.html` | Detail page for event 241347 |
| `tests/fixtures/c1_bankeauction/detail_not_found.html` | The 404 page |
| `tests/fixtures/c1_bankeauction/detail_property_not_found.html` | `/property/detail/{unknown}`: HTTP 200 with blank fields |
| `tests/fixtures/c1_bankeauction/listing_wide_page1.json` | Page 1 of the wide price range, with vehicle rows |
| `tests/fixtures/c1_bankeauction/listing_past_end.json` | Offset 1010: page 1 again |

Replace borrower and owner names (in descriptions, the NIT ref, the title and the borrower field) with fake names before committing.
