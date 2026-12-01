# C1 Bankeauctions: code guide for maintainers

This guide explains every file and function in `scrapers/sources/c1_bankeauction/`: what it does, why it is written that way, and how to change it safely. Read it next to the code.

Related docs:

- [C1_BANKEAUCTION_SOURCE.md](C1_BANKEAUCTION_SOURCE.md): how the site behaves, and the decisions made.
- [C1_BANKEAUCTION_LIVE_CRAWL_PLAN.md](C1_BANKEAUCTION_LIVE_CRAWL_PLAN.md): the crawl design.
- [C1_BANKEAUCTION_FIELD_COMPARISON.md](C1_BANKEAUCTION_FIELD_COMPARISON.md): fields compared with BAANKNET, and the normalisation still to do.

---

## 1. The big picture

The scraper copies **live auctions** from bankeauctions.com into Auctra. A person doing it by hand would:

1. open the auction list,
2. go through every page,
  1. open each auction's d₹₹etail page,
3. copy its details into Auctra's form,
4. submit it.

The code does the same, in two jobs:


| Job          | Method                   | What it does                                           | Later run by |
| ------------ | ------------------------ | ------------------------------------------------------ | ------------ |
| **Discover** | `C1Scraper.discover()`   | Find every live auction (steps 1–2)                    | the daemon   |
| **Process**  | `C1Scraper.process(row)` | Fetch one auction's detail page and map it (steps 3–4) | the worker   |


Step 5, sending to Auctra, is shared code (`ingestion/v1`), the same as BAANKNET.

### Who calls whom

```
scraper.py  C1Scraper ─────────────────────────────── the only file that uses the network
   │
   ├─ discover()
   │    ├─ live_total()  ──► listing.py      build the request, parse the JSON
   │    ├─ plan_leaves() ──► price_split.py  split prices into ranges of ≤ 1000
   │    └─ page_leaf()   ──► paging.py       page each range, guard against site quirks
   │
   └─ process(row)
        ├─ fetch_detail() ─► detail.py       read the label/value pairs
        ├─ canonical_detail_url() ─► urls.py
        └─ map_c1_auction() ─► mapping.py    build the AuctionSubmission

constants.py, config.py: values every file shares
```



### The three rules the code follows

1. **Only** `scraper.py` **touches the network.** Every other file is *pure*: input in, output out, no side effects. That's why ~65 tests run in under a second, offline.
2. **Reuse shared code; don't copy BAANKNET's.** `BaseScraper`, `HttpClient`, `TieredRateLimiter` and `ingestion/v1` are all reused.
3. **Report problems; don't crash.** A run missing 2 listings still delivers the other 1,298, and says it is incomplete.

---



## 2. One auction, end to end, with real values

Event **241942**, a shop in Bhavnagar (fixtures `listing_page.json` and `detail_normal.html`).


| Step                            | Code                                       | Value                                                                                                                                                                                                                                         |
| ------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. List row arrives as an array | site JSON                                  | `["/public/uploads/bank/…jpg", "241942", "HDB Financial Services Limited", "ALL THAT PIECE…", "Bhavnagar", "16 Oct 2026", "4184460.00", "418446.00", "SARFAESI", "--", "240756", "0", "Immovable", "Commerical", "0"]`                        |
| 2. Paired with column names     | `listing.parse_listing_response`           | `{"a.id": "241942", "a.productID": "240756", "a.reserve_price": "4184460.00", …}`                                                                                                                                                             |
| 3. Becomes a `ListingRow`       | `listing.COLUMNS` maps names → attributes  | `ListingRow(event_id="241942", product_id="240756", reserve_price="4184460.00", category="Immovable", sub_category="Commerical", city="Bhavnagar", …)`                                                                                        |
| 4. Detail page fetched          | `scraper.fetch_detail("240756")`           | `GET /property/detail/240756`                                                                                                                                                                                                                 |
| 5. Labels read                  | `detail.parse_detail_page`                 | `{"Event No.": "241942", "Event Branch": "HDB …, Lower Parel, Mumbai - BO", "Auction Start Date and Time": "19 Oct 2026 10:30", "Borrower's Name": "…", …}`, plus links `{"View NIT Documents": ["/public/uploads/event_auction/ce03….zip"]}` |
| 6. Safety check                 | `map_c1_auction`                           | detail `Event No.` `"241942"` == row `"241942"`, so continue                                                                                                                                                                                  |
| 7. Values converted             | `mapping.py` helpers                       | `"4184460.00"` → `4184460.0`; `"19 Oct 2026 10:30"` (IST) → `2026-10-19 05:00 UTC`; `"Commerical"` → `COMMERCIAL`; `"Immovable"` → `PROPERTY`                                                                                                 |
| 8. Public link built            | `urls.canonical_detail_url`                | `https://www.bankeauctions.com/immovable-commerical-bhavnagar-240756`                                                                                                                                                                         |
| 9. Record built                 | `AuctionSubmission(...)`                   | `source_name="c1_bankeauction"`, `external_id="241942"`, …                                                                                                                                                                                    |
| 10. Wire format (shared code)   | `ingestion.v1.serializer.serialize_record` | `recordKey: "C1BANKEAUCTION:241942"`, `auction.status: "SCHEDULED"`, hashes, …                                                                                                                                                                |


---



## 3. File by file



### 3.1 `constants.py`: fixed facts about the site


| Name             | Value                           | Why                                                                                                                                                                                              |
| ---------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SOURCE_NAME`    | `"c1_bankeauction"`             | Used as `scraper_name` and `source_name`. The shared identity code turns it into the record-key prefix `C1BANKEAUCTION:`, and the settings into the env var `C1_BANKEAUCTION_SCRAPER_CREDENTIAL` |
| `SITE_ORIGIN`    | `https://www.bankeauctions.com` | Base URL for every request and link                                                                                                                                                              |
| `LISTING_PATH`   | `/home/liveAuctionDatatable//`  | The list endpoint. The double slash is the site's own; keep it                                                                                                                                   |
| `DETAIL_PATH`    | `/property/detail/{product_id}` | Detail page by product ID, independent of category or city spelling                                                                                                                              |
| `PAGE_SIZE`      | `10`                            | The site ignores any other page size                                                                                                                                                             |
| `MAX_OFFSET`     | `1000`                          | Offsets above this silently return page 1 again                                                                                                                                                  |
| `MAX_LEAF_COUNT` | `1000`                          | The most auctions one price range may hold before it is split                                                                                                                                    |
| `ALL_BANKS`      | `"Organisation/Bank Name"`      | The form's placeholder text, which the server treats as "all banks"                                                                                                                              |


**If the site changes:** most site-level changes are a one-line edit here (e.g. a new page size or path).

### 3.2 `config.py`: tunable settings

`C1Config` is a **pydantic** model: a typed record that **validates** its values when created.


| Field                                        | Default   | Meaning                                                  |
| -------------------------------------------- | --------- | -------------------------------------------------------- |
| `listing_request_delay_seconds`              | 10        | Wait between list pages                                  |
| `detail_request_delay_seconds`               | 5         | Wait between detail pages                                |
| `jitter_min_seconds` / `jitter_max_seconds`  | 0.3 / 1.2 | A random extra wait, so requests aren't machine-regular  |
| `max_listings`                               | `None`    | Development cap. `None` = no cap                         |
| `batch_size`, `output_dir`, `sqs_queue_name` | —         | For the daemon and worker; kept separate from BAANKNET's |


- `Field(default=10.0, gt=0)`: `gt` = "greater than", `ge` = "greater than or equal". Invalid values fail at startup, not hours into a run.
- `jitter_range_is_ordered` (a `@model_validator`): a rule that needs two fields (min ≤ max).
- `load_c1_config(settings)`: the defaults, plus one override from the env var `C1_BANKEAUCTION_SQS_QUEUE_NAME`. `model_copy(update=…)` returns a new config instead of changing the old one.



### 3.3 `listing.py`: the list endpoint

`ListingFormatError` is raised when the response isn't the expected table shape. It's a subclass of `ValueError`, so callers can catch it specifically.

`COLUMNS` maps the site's column names (from `sColumns`) to our attribute names:

```python
"a.id": "event_id", "a.productID": "product_id", "a.reserve_price": "reserve_price", …
```

Rows are read **by name, not position**, so a reordered column can't silently shift values. A *missing* column fails loudly (see below).

`ListingRow` (`@dataclass(frozen=True)`) is one auction row. `frozen=True` means it can't be changed after creation, so a row can't be accidentally modified as it passes through the code. All values are kept as **raw strings**; converting them is the mapper's job.

`ListingPage` holds:

- `count`: the site's `iTotalDisplayRecords`, how many auctions match the filter;
- `rows`;
- `malformed_count`: rows skipped as broken;
- `event_ids` (a property): the set of IDs on this page, used by the wrap guard.

`format_rupees(paise)` turns `200000001` into `"2000000.01"`. We work in **paise (integers)** inside the code and send rupees with 2 decimals on the wire. See §3.4 for why.

`listing_query(lo_paise, hi_paise)` builds the URL filters for one price range:

- `tmpAct=0` always: `1` means "first load" and ignores the offset;
- explicit min and max price: an empty max returns 0 results;
- every other filter set to the site's "all" placeholder.

`unfiltered_query()` is min `0` with an **empty** max. It's the one query that means "no price filter", and it's only used to read the live total.

`listing_form(offset)` builds the form body: `sEcho`, `iColumns`, `iDisplayStart=<offset>`, `iDisplayLength=10`. Only these four are needed; the browser sends 60+.

`_text(value)` turns any JSON value into a stripped string, or `None` if empty.

`parse_listing_response(body)`, step by step:

1. If `body` is a string, `json.loads` it. The server labels its JSON as `text/html`, so it arrives as text.
2. Check it's an object with `sColumns` (a string) and `aaData` (a list). Otherwise raise `ListingFormatError`.
3. Split `sColumns` on commas and check every name in `COLUMNS` is present. Otherwise raise an error **naming the missing column**.
4. Read `iTotalDisplayRecords` as an int.
5. For each row:
  - skip it (`malformed += 1`) if it's not a list of the right length, or has no event or product ID;
  - otherwise pair it with the names (`dict(zip(names, raw))`) and build a `ListingRow`.



### 3.4 `price_split.py`: getting past the 1,000 limit

**The problem:** the site only pages up to offset 1000, about 1,010 rows. There are 1,300+ live auctions.

**The fix:** ask for one **price range** at a time, and split any range with more than 1,000 auctions in half.

**Why paise (integers)?** Money in floating point is imprecise (`0.1 + 0.2 != 0.3`). With whole paise:

- `mid + 1` is exactly "the next paisa", so two ranges can never overlap or leave a gap;
- comparisons are exact.


| Name                            | What                                                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TOP_PAISE`                     | The top bound, ₹10,00,00,00,00,000 in paise. The site needs an explicit max                                                                                        |
| `DEFAULT_BANDS`                 | Six starting ranges (up to 10 L, 10–25 L, 25–50 L, 50 L–1 Cr, 1–5 Cr, 5 Cr+). Starting from realistic bands avoids ~20 wasted requests halving from ₹10 lakh crore |
| `FirstPage`                     | A type alias: "a function `(lo, hi) → ListingPage`"                                                                                                                |
| `rupees_to_paise("2000000.01")` | `200000001`. `Decimal` avoids float errors                                                                                                                         |
| `Leaf`                          | One final price range: bounds, `count`, `first_rows` (the offset-0 page, kept so it isn't fetched twice), and `capped`                                             |
| `SplitPlan`                     | All leaves, plus `problems`, `leaf_total` and `is_complete`                                                                                                        |


`split_range(first_page, lo, hi)` (recursive: it calls itself):

```
ask first_page(lo, hi)                → count
count ≤ 1000?   → one Leaf              (done)
lo == hi?       → one Leaf, capped=True (can't split one exact price)
otherwise       → mid = (lo + hi) // 2
                  split_range(lo, mid) + split_range(mid + 1, hi)
```

`//` is integer division. Each half is checked again, so only ranges still over 1,000 are cut further.

`check_bands(bands)` proves the bands start at 0, aren't reversed, and that each starts exactly one paisa after the previous one ends. It runs every time, so a bad edit to `DEFAULT_BANDS` fails immediately.

`plan_leaves(first_page, total, bands)` runs `split_range` for every band, then records problems:

- a capped leaf: more than 1,000 at one price, of which only 1,000 are reachable;
- `leaf_total != total`: the ranges don't add up to the site's total (listings changed mid-run, or a price above `TOP_PAISE`).

`first_page` is **passed in as a function**: tests pass a fake site, and `C1Scraper` passes its real method.

### 3.5 `paging.py`: collecting every auction in a range

`FetchPage` is a type alias: a function `(lo, hi, offset) → ListingPage`.

`LeafResult` holds the leaf, its unique `rows`, and `problems`.

`_reachable(leaf)` = `min(count, 1010)`: how many rows can actually be fetched (offsets 0…1000 give at most 1,010).

`_collect(leaf, fetch_page, rows)`**:**

1. `first_ids` = the IDs from the probe page (offset 0).
2. For each offset 10, 20, … up to `_reachable`:
  - fetch the page;
  - **wrap guard:** if the page's IDs are *exactly* `first_ids`, the site has wrapped back to page 1. Return the problem and stop;
  - otherwise add each row to the `rows` dict. `setdefault` keeps the first copy if an ID repeats.
3. Return `None` (no problem).

`page_leaf(leaf, fetch_page)`**:**

1. Start `rows` from the probe's rows (a dict keyed by event ID, so duplicates collapse).
2. Run `_collect`. On a wrap, record it.
3. If fewer unique rows than expected, **run** `_collect` **once more**. Listings removed mid-paging shift rows by one, and a second pass usually picks up the stragglers.
4. Still short? Record "collected X, expected Y".

**Why "whole page equals page 1" and not "any repeated ID":** when one auction is removed during paging, the next page legitimately repeats one ID. Treating that as a wrap would give false alarms. A real wrap repeats page 1 exactly.

### 3.6 `detail.py`: reading a detail page

The page is HTML with a very regular pattern:

```html
<div class="... detl-left">Reserve Price :</div>
<div class="... detl-right">41,84,460.00</div>
```

`DetailPage` holds:

- `fields`: `{label: value}`;
- `links`: `{label: [hrefs]}`;
- `event_id`: `fields["Event No."]`, or `None`.

`_DetailParser(HTMLParser)` uses Python's **built-in** HTML parser, so no extra dependency. `HTMLParser` calls our methods as it reads the HTML:


| Method                        | Called when                           | What we do                                                                                                                                                                       |
| ----------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `handle_starttag(tag, attrs)` | an opening tag like `<div class="x">` | Not capturing yet and it's a `div` with class `detl-left`/`detl-right`? Start capturing that side. Already capturing? Count nested `div`s (`_depth`) and remember any `<a href>` |
| `handle_data(data)`           | text between tags                     | If capturing, collect the text                                                                                                                                                   |
| `handle_endtag(tag)`          | a closing tag like `</div>`           | If capturing and it's a `div`: a nested one closing just lowers `_depth`; *our* div closing calls `_finish()`                                                                    |
| `_finish()`                   | our box closed                        | Collapse whitespace. Left box → remember as the label (with `:` stripped). Right box → store `fields[label] = text` and its links                                                |


**Why count nested divs:** a value box could contain inner `div`s. Without `_depth`, the first inner `</div>` would end the capture early.

`parse_detail_page(html)` creates a parser, feeds it the HTML, and returns `DetailPage`.

If the site adds a new label, nothing breaks: it's one more key in `fields`.

### 3.7 `urls.py`: links

- `_slug(value)`: spaces → `-`, lowercase. This is *exactly* what the site's own JavaScript does, nothing more, so our links match the site's.
- `canonical_detail_url(category, sub, city, product_id)`: `/{category}-{sub}-{city}-{productID}`, with brackets removed from the city as the site does. This is the page's own `rel="canonical"` link, stored as `sourceUrl` so stewards open the real public page.
- `detail_fetch_url(product_id)`: `/property/detail/{id}` (used by the sample tool, and handy for debugging).
- `absolute_url(href)`: turns `/public/…zip` into a full URL.



### 3.8 `mapping.py`: building the Auctra record

**Constants:**

- `IST`**:** India's timezone (+05:30). The site writes local times; Auctra stores UTC.
- `TEXT_MAX = 500`**:** the contract's limit for short text fields such as `borrowerName`, `subType`, `bankBranch` and `city`.
- `MISSING`**:** the site's ways of saying "nothing" (`--`, `Not available`, `null`…), all turned into `None`.
- **Label constants** (`BANK`, `BRANCH`, `AUCTION_START`…): the exact detail-page labels. If the site renames a label, change it in one place.
- `_PROPERTY_TYPES`**:** keyword → type, **checked in order, first match wins.** Order matters:
  - "Residential Plot" contains both "plot" and "residential". "plot" comes first, so it's `LAND_PLOT`;
  - "commer" also matches the site's typo "Commerical".

`MappingIssue(event_id, reason)` is returned instead of a record when something is wrong. It's frozen, like `ListingRow`.

**Helpers** (each with its own tests):


| Function                    | In → out                                                                                         | Notes                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `clean(v)`                  | `" Not available "` → `None`; `"A B"` → `"A B"`                                                  | Collapses whitespace, and maps "missing" markers to `None`              |
| `clean_block(v)`            | Keeps line breaks                                                                                | For multi-lot descriptions (one lot per line)                           |
| `parse_rupees(v)`           | `"41,84,460.00"` → `4184460.0`                                                                   | Strips commas and ₹. `0` or invalid → `None`                            |
| `parse_ist_datetime(v)`     | `"19 Oct 2026 10:30"` → `2026-10-19 05:00 UTC`                                                   | A year before 2000 → `None`: a blank page shows `01 Jan 1970`           |
| `parse_listing_date(v)`     | `"16 Oct 2026"` → `date(2026, 10, 16)`                                                           | The list only has a date, no time                                       |
| `map_property_type(sub)`    | `"Flat"` → `RESIDENTIAL_APARTMENT`                                                               | First keyword match; anything unknown → `OTHER`                         |
| `map_asset_class(cat, sub)` | `"Immovable…"` → `PROPERTY`; `"Movable"` + vehicle word → `VEHICLE`; other movable → `MACHINERY` | Anusha's rule: never drop inventory                                     |
| `limit(text)`               | Cuts to 500 characters                                                                           | The contract limit                                                      |
| `_notice_documents(detail)` | NIT links → `DocumentRef(document_type="NOTICE", …)`                                             | The link, as a reference. The files themselves are downloaded and extracted by `fetch_notice` / `documents.py` (§3.12), and uploaded by `assets.upload_assets` (§3.13) |


`map_c1_auction(row, detail, *, source_url)`**:**

1. **Safety check:** `detail.event_id` must equal `row.event_id`. Otherwise return a `MappingIssue`. This catches a blank page (`/property/detail/{unknown}` returns 200 with nothing) and a product that now shows a different event.
2. Pick the category and sub category: the list row first, with the detail page as a fallback (`a or b`).
3. Build the `AuctionSubmission`:


| Field                                            | From                                                                 | Why there                                                                  |
| ------------------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `external_id`, `external_property_id`            | row (event no., product ID)                                          | Stable identity → `C1BANKEAUCTION:<event>`                                 |
| `bank_name`, `legal_action`                      | row, falling back to detail                                          | Present in both                                                            |
| `bank_branch`                                    | detail                                                               | Only on the detail page                                                    |
| `reserve_price`, `emd_amount`                    | **row**                                                              | Plain numbers (`4184460.00`), easier than the detail page's `41,84,460.00` |
| `auction_start_at`, `auction_end_at`, inspection | detail                                                               | Only on the detail page; the list has no auction time                      |
| `emd_deadline_at`                                | detail's offer last date, falling back to the list's `bid_last_date` | The detail page has the time; the list has only the date                   |
| `asset_class`                                    | `map_asset_class`                                                    | See above                                                                  |
| `documents`                                      | NIT link                                                             | Reference; the PDFs come from §3.12                                        |
| `property.address.city`, `sub_type`              | row                                                                  | Capped at 500                                                              |
| `property.property_type`                         | `map_property_type(sub_category)`                                    |                                                                            |
| `property.description`                           | row (full text), falling back to detail                              | The website clips it to 80 characters; the JSON doesn't                    |
| `property.borrower_name`                         | detail                                                               | Kept (decided), capped at 500                                              |


**Not filled yet** (see the field comparison doc): `address.line1`, `address.state`, `title`, area. Until they are, every record is blocked from approval in Auctra.

### 3.9 `scraper.py`: `C1Scraper`, the only network code

`USER_AGENT`**:** an honest user agent, `auctra-scrapers/c1-bankeauction`.

`_PacedLimiter`**:** an adapter.

- `BaseScraper.fetch()` always calls `self.rate_limiter.wait()`, which has one speed.
- We need two: 10 s for list pages and 5 s for detail pages.
- This class has the same `wait()`, but remembers a `pace` (`"listing"`/`"detail"`) and passes it to the shared `TieredRateLimiter`.

That way we didn't have to copy `fetch()`, which is what BAANKNET did.

`DiscoveryResult`**:** `total`, `rows`, `problems`, `is_complete`.

`C1Scraper(BaseScraper)` inherits `fetch()`, `self.http` (retries, timeouts, size limits), `self.logger` and `self.settings`.


| Member                                                | What / why                                                                                                                                                                                         |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scraper_name`, `endpoint`, `requires_api_key`        | Required by `BaseScraper`. `ClassVar` = shared by all instances                                                                                                                                    |
| `__init__`                                            | 1. Load the config (tests pass a fast one). 2. `super().__init__()` builds the shared pieces. 3. Replace the rate limiter with the two-speed one                                                   |
| `build_headers()`                                     | Our user agent and `Accept: */*`. Overrides the base version, which would add an `Authorization` header this site doesn't need                                                                     |
| `paced_fetch(path, pace, **kwargs)`                   | Sets the pace, then calls the normal shared `fetch`. `**kwargs` passes extra arguments (`method`, `form_data`) through                                                                             |
| `_listing(query, offset)`                             | POST with the filters in the URL and the offset in a **form body**. Parses `response.text`, because the site labels its JSON `text/html`. A bad response becomes a `ScrapeError` naming the offset |
| `listing_page(lo, hi, offset)` / `first_page(lo, hi)` | **Exactly** the function shapes `paging.py` and `price_split.py` expect, so they plug straight in                                                                                                  |
| `live_total()`                                        | `_listing(unfiltered_query(), 0).count`                                                                                                                                                            |
| `fetch_detail(product_id)`                            | GET at detail pace → `parse_detail_page`                                                                                                                                                           |
| `discover(limit)`                                     | See below                                                                                                                                                                                          |
| `process(row)`                                        | `fetch_detail` → `canonical_detail_url` → `map_c1_auction`                                                                                                                                         |
| `parse_response`                                      | Required by `BaseScraper`. Raises a clear error, because C1 has no single response containing all auctions                                                                                         |
| `scrape()`                                            | Convenience: discover everything and process each row, skipping `MappingIssue`s with a warning. Lets `BaseScraper.run()` work for quick local tests                                                |


`discover(limit=None)`**, step by step:**

1. `limit = limit or config.max_listings`.
2. `total = live_total()`: what the site says exists.
3. `plan = plan_leaves(self.first_page, total)`: probe the bands and split. Copy any plan problems into the result.
4. **Wide check:** the count for `0 … TOP_PAISE` should equal `total`. If not, record it (possibly a price above our top bound).
5. For each leaf: `page_leaf` (guards included), add its problems, then add rows **not already seen** (de-duplicates across leaves).
6. If a cap is set and reached: record "stopped at the N-listing cap" and return early.

**How many requests?** For about 1,300 auctions: 1 total + 1 wide check + 6 band probes + a few split probes + about 130 pages, so about 140 list requests (about 25 minutes at 10 s each). Then one detail page per auction (about 1,300 × 5 s, about 2 hours).

### 3.10 `run.py`: the one-shot local run

`run_once(settings, config, limit=None)` is the `run` command's engine:

1. Uses `INGESTION_SINK` (`local` default; `http` sends to the API with `C1_BANKEAUCTION_SCRAPER_CREDENTIAL`, uploads NIT PDFs and completes the run). The daemon and listener are the production path ([C1_OPERATIONS_RUNBOOK.md](C1_OPERATIONS_RUNBOOK.md)).
2. Creates a `client_run_id` (UUID), a `scope` (`source`, `maxListings`), the **shared** sink (`create_batch_sink`, writing to `output/c1_bankeauction/batches/<clientRunId>/`) and the **shared** `BatchBuffer`.
3. `discover()`. If it raises `ScrapeError`: write a `failed` summary and exit 1.
4. For each row, `process()`:
   - a `MappingIssue`, or a failed detail fetch, goes into **`skipped.json`** with its reason;
   - otherwise `serialize_record` with **`observedAt = now` for each record**, then `buffer.add`.
5. `deliver(batches)`: `sink.accept_batch` (the local sink **validates every batch against the API contract** before writing it), **then `buffer.commit_accepted(meta)`**. The buffer's counters advance only after acceptance, which keeps "discovered" separate from "accepted".
6. Flush, then write `run-summary.json`:

| Situation | `runState` | `isComplete` | Exit |
|---|---|---|---|
| Everything found and no problems | `complete` | true | 0 |
| Stopped at the `--limit` cap | `limited` | false | 0 |
| Any other discovery problem (sum mismatch, wrap, short leaf) | `partial` | false | 3 |
| Discovery failed | `failed` | false | 1 |
| Wrong sink setting | — | — | 2 |

### 3.11 `cli.py` and the registry

- `cli.py` defines `python run.py c1_bankeauction run [--limit N]` and rejects `--limit` ≤ 0.
- `scrapers/registry.py` maps `c1bankeauction` → `scrapers.sources.c1_bankeauction.cli`. The dispatcher strips `_` and `-`, so `c1_bankeauction`, `c1-bankeauction` and `c1bankeauction` all work.
- `daemon` and `worker` subcommands come with the runtime wiring.

If your `.env` uses `INGESTION_SINK=http` (BAANKNET's live setting), override it for one command:
```bash
INGESTION_SINK=local python run.py c1_bankeauction run --limit 10
```

### 3.12 `documents.py` and `C1Scraper.fetch_notice`: NIT sale notices

**`fetch_notice(zip_url, product_id)`** (in `scraper.py`):
- waits at **detail** pace;
- downloads with the shared `download_bytes` (binary, with retries), capped at `MAX_ZIP_BYTES`, sending **`Referer: /property/detail/{product_id}`**. That's the header the site requires, approved by Baliga for NIT zips only;
- a download error or an unusable file becomes a `ScrapeError`.

`self.download` holds the downloader, so tests swap in a fake.

**`extract_notice_pdfs(zip_bytes)` → `NoticeBundle(files, skipped)`**, in order:

| Check | Why |
|---|---|
| Starts with `PK` | Otherwise it's the site's HTML error page. The error includes the start of the text |
| ≤ `MAX_ZIP_BYTES` (50 MB) | Seen: 3–4 MB |
| Opens as a zip | A broken download becomes a clear error |
| ≤ `MAX_FILES` (50) files and ≤ `MAX_TOTAL_UNCOMPRESSED` (200 MB) | **Zip-bomb guard**: a tiny zip can expand to gigabytes |
| Each member: name ends `.pdf`, not a duplicate name, read with a hard cap of `MAX_PDF_BYTES` (25 MB, Auctra's limit), content starts with `%PDF` | Only real PDFs within Auctra's limit. `_read_capped` stops reading once over the cap, because a zip's size header can lie |
| `PurePosixPath(name).name` | Never trusts folder paths inside a zip (`../../x.pdf` → `x.pdf`) |

Files that fail a member check go into `skipped`, with a reason; the rest are returned as `NoticeFile(filename, member, data)`.

### 3.13 `assets.py`: uploading the NIT PDFs (Option A, approved by Anusha)

The shared `RecordAssetUploader.upload_record_assets` can't fetch NIT zips: it would need this auction's Referer, and one zip holds several PDFs. So C1 does the fetch and unzip itself, and uses the uploader only to **store** each PDF. Design and the rejected alternative: `docs/C1_NIT_UPLOAD_OPTIONS.md`.

**`is_notice_zip(doc)`:** `document_type` is NOTICE and the URL path ends in `.zip` (ignoring case and query string).

**`upload_assets(auction, *, product_id, record_key, uploader, fetcher, logger)`**, in order:

1. Split the documents: NIT zips on one side, everything else on the other. The zips are taken off `auction.documents`, because `upload_record_assets` replaces that list and would otherwise try to download the zip without a Referer.
2. For each zip: `fetcher.fetch_notice(zip_url, product_id)` (normally `C1Scraper`; tests pass a fake).
   - `ScrapeError` (blocked, broken, too big) → log a warning, **skip that zip only**. The auction still goes through.
   - Each `bundle.skipped` reason is logged.
3. For each PDF: `uploader.store_document_bytes(...)`, then a `DocumentRef` with the zip's document type (NOTICE), `source_document_id = "<zip url>#<filename>"`, `mime_type = application/pdf`, and the returned `storage`.
   - A filename already used by an earlier zip in the same record is skipped. Auctra's mint idempotency key is per filename within a record, so two different `notice.pdf` files would clash.
4. `upload_record_assets` for the remaining documents (normal path).
5. Result: `notices + other documents`.

An error from Auctra while storing (mint / PUT / complete) is **not** caught, so the record fails and is retried, the same as BAANKNET.

**Who calls it:** the C1 listener (`listener.py`, `process_listing`) and the HTTP one-shot run, once per record. The local JSON run doesn't upload anything.

---



## 4. Shared code changed for C1


| File                            | Change                                                                                                                  | Effect on BAANKNET                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `utils/http_client.py`          | `post(..., form_data=…)` sends `application/x-www-form-urlencoded`. Passing both `body` and `form_data` raises an error | None: JSON stays the default                |
| `utils/http_client.py`          | Retries `ConnectionError` (e.g. the server closing the connection mid-response)                                         | Positive: such errors used to crash the run |
| `scrapers/base/base_scraper.py` | `fetch(..., form_data=…)` passes it to the client                                                                       | None                                        |
| `ingestion/assets/uploader.py`  | New public `store_document_bytes(data, record_key, filename, …)`: stores bytes the source already has, as a DOCUMENT, through the existing private `_upload_bytes` | None: a new method; nothing else changed |


---



## 5. Tests: where each behaviour is proven

All in `tests/scrapers/sources/c1_bankeauction/`, using fixtures from `tests/fixtures/c1_bankeauction/`.


| File                                  | Proves                                                                                                                                                                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `test_c1_bankeauction_listing.py`     | Columns read by name (a reordered response still reads correctly); text accepted as JSON; multi-lot descriptions kept whole; a missing column, an HTML error page or broken rows are handled; the request uses `tmpAct=0` and explicit prices                                                 |
| `test_c1_bankeauction_price_split.py` | Paise conversion; bands have no gaps; 2,400 auctions split under 1,000 with no overlap; one-price cap; total mismatch reported                                                                                                                   |
| `test_c1_bankeauction_paging.py`      | Offsets 10, 20…; whole-page wrap detected (including with the real past-the-end fixture); a shifted row recovered on the second pass; still-short reported; never past offset 1000                                                               |
| `test_c1_bankeauction_documents.py` | NIT extraction: all PDFs kept, non-PDFs and fake PDFs skipped, folder paths dropped, the site's HTML error and broken zips rejected, per-file size cap, zip-bomb and file-count guards; `fetch_notice` sends the detail page as `Referer` and turns failures into `ScrapeError` |
| `test_c1_bankeauction_detail.py`      | Every label read from the real pages; NIT link; multi-lot; 404 page; URL building                                                                                                                                                                |
| `test_c1_bankeauction_mapping.py`     | Every helper; a full auction; NIT as a reference; multi-lot lines kept; wrong or blank detail page rejected; vehicles → `VEHICLE`; borrower capped at 500; stable `C1BANKEAUCTION:` key; wire output valid against the API's record schema       |
| `test_c1_bankeauction_run.py` | Complete run writes contract-valid batches, a summary and an empty skip list; the cap gives `limited`; an unmappable auction lands in `skipped.json` with its reason; discovery failure exits 1; http sink refused; CLI and dispatch |
| `test_c1_bankeauction_assets.py` | Each PDF in a zip becomes its own stored NOTICE and the zip is never downloaded by the shared uploader; a blocked zip skips only the notices; a filename repeated across zips is uploaded once; an Auctra upload error is raised; `is_notice_zip` |
| `helpers.py` | The shared fake site (`FakeSite`, `make_row`, `fake_scraper`) |
| `test_c1_bankeauction_scraper.py`     | A **fake site** with the live paging behaviour: 1,300 auctions in one band all found without passing offset 1000; dev cap; detail fetch and mapping; 403 / HTML error → `ScrapeError`; listing vs detail pacing; user agent; queue-name override |


Run them:

```bash
python -m pytest -q tests/scrapers/sources/c1_bankeauction
```

Live sample (capped at 25, writes a report to `output/`, which git ignores):

```bash
python -m tools.sample_c1_bankeauction --limit 10
```

---



## 6. How to change common things


| Situation                                      | Where                                       | What to do                                                                                                        |
| ---------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| A new sub category maps to `OTHER`             | `mapping._PROPERTY_TYPES`                   | Add a `(keyword, TYPE)` pair **in the right order** (more specific first). Add a case to `test_map_property_type` |
| A new "missing" marker appears (e.g. `"N.A."`) | `mapping.MISSING`                           | Add it in lowercase                                                                                               |
| The site renames a list column                 | `listing.COLUMNS`                           | Change the key. The listing tests fail with "columns missing: …" until you do                                     |
| The site renames a detail label                | `mapping.py` label constants                | Change the constant. The mapping tests show which field went empty                                                |
| A new date format                              | `parse_ist_datetime` / `parse_listing_date` | Add a second `strptime` format, plus tests                                                                        |
| Pacing needs to change                         | `config.C1Config` defaults                  | Keep listing ≥ detail delay. Respect any rate-limit response                                                      |
| The page size or offset ceiling changes        | `constants.PAGE_SIZE` / `MAX_OFFSET`        | One line each. The paging tests cover the logic                                                                   |
| Prices exceed ₹10 lakh crore                   | `price_split.TOP_PAISE`                     | Raise it. The "wide check" problem in `discover()` tells you when                                                 |
| Too many split probes                          | `price_split.DEFAULT_BANDS`                 | Adjust the bands. `check_bands` rejects gaps or overlaps                                                          |
| Add a new field (e.g. state)                   | `mapping.map_c1_auction`                    | Read it from `row` or `detail.fields`, add a helper with tests, and a fixture assertion                           |
| The site starts blocking (403, CAPTCHA)        | —                                           | The run stops with a `ScrapeError`. **Don't work around it**; raise it                                            |


---



## 7. Debugging playbook


| Symptom                                         | Likely cause                                                | Check                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `Unexpected listing response … columns missing` | The site changed its columns                                | Save a fresh list response; compare `sColumns` with `listing.COLUMNS`                     |
| `Unexpected listing response … not JSON`        | An error page instead of data (block, maintenance)          | Open the URL in a browser; read the HTML                                                  |
| `offset N returned page 1 again`                | Paging past what the site serves, or `tmpAct=1`             | Check `listing_query` still sends `tmpAct=0`; check the leaf's count                      |
| `leaf counts sum to X, total is Y`              | Listings added or removed mid-run                           | Normal on a long run; the next run catches up. Investigate only if it's large or constant |
| `price range 0-… has X, live total is Y`        | A reserve above `TOP_PAISE`, or churn                       | Look for unusually high reserves                                                          |
| `detail page is for event 'X', not 'Y'`         | Blank page (unknown product) or the product's event changed | Open `/property/detail/<product>` in a browser                                            |
| A field is empty in the sample report           | Label renamed, or missing on that auction                   | Look at `records.json` and the page's labels                                              |
| Run crashes on a network error                  | The client gave up after its retries                        | Usually the site was down. Re-run later                                                   |


---



## 8. Python used in this code


| Construct                                            | Meaning here                                                                        |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `from __future__ import annotations`                 | Type hints can name classes defined later in the file                               |
| `@dataclass` / `@dataclass(frozen=True)`             | A typed record class; `frozen` makes it read-only                                   |
| `field(default_factory=list)`                        | A fresh empty list per object (a plain `= []` would be shared by all)               |
| `@property`                                          | A method used like a field: `page.event_ids`                                        |
| `str | None`                                         | "a string or nothing"                                                               |
| `Callable[[int, int], ListingPage]`                  | "a function taking two ints and returning a `ListingPage`"                          |
| `ClassVar[str]`                                      | A value on the class itself, shared by every instance                               |
| `class C1Scraper(BaseScraper)`, `super().__init__()` | Inheritance: reuse the parent's behaviour, then add to it                           |
| `try / except X as exc: raise Y(...) from exc`       | Turn a low-level error into a clearer one, keeping the original attached            |
| `a or b`                                             | `a` if it has a value, otherwise `b`                                                |
| `dict(zip(names, values))`                           | Pair two lists into a dictionary                                                    |
| `rows.setdefault(key, value)`                        | Add only if the key isn't already there                                             |
| `set()`, `frozenset()`                               | Collections for fast "already seen?" checks; `frozenset` can be compared as a whole |
| `**kwargs`                                           | Pass extra named arguments through unchanged                                        |
| `//`                                                 | Integer division                                                                    |
| `Decimal`                                            | Exact decimal arithmetic for money                                                  |
| `HTMLParser` subclass                                | Python's built-in HTML reader; it calls our `handle_*` methods as it reads          |


