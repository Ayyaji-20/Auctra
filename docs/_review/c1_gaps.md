# C1 Bankeauctions: what is missing for production (review at 5792a6b)

Read-only review of `scrapers/sources/c1_bankeauction/` (1,753 lines), its tests (185 passing),
`tools/sample_c1_bankeauction.py`, `docs/C1_*.md`, and the auctra-api side (`refactored-branch`
at 9298829).

## 1. Done (verified in code)

| Area | Where |
|---|---|
| Discovery by state (36 states), price split above 1,000 rows, offset paging with a second pass | `scraper.py:156-211`, `price_split.py`, `paging.py` |
| Detail page parsing (label/value pairs, links) | `detail.py` |
| Mapping to `AuctionSubmission`, record key `C1BANKEAUCTION:<event no>` | `mapping.py:182-240` |
| Title `<sub category> in <city>, <state>` (A3) | `mapping.py:156` |
| Address line 1 / district / PIN, word for word (A2) | `address.py` |
| Area: land, built-up, carpet, as written, regional units (A4) | `area.py` |
| Gold auctions skipped (A8) | `mapping.py:146-153` |
| Pacing 60 s list / 10 s detail (D2) | `config.py:15-16` |
| NIT zip download with Referer, safe unzip (name only, per-file cap, file-count cap) | `scraper.py:131`, `documents.py` |
| NIT PDFs uploaded one by one (`store_document_bytes`) | `assets.py` (**not wired, see 2.3**) |
| Local one-shot run, `skipped.json`, run summary | `run.py`, `cli.py` |
| API: regional area units in contract + enum (merged in 557226c) | auctra-api |

## 2. Missing, in order

### 2.1 Daemon + worker service (plan B, the main gap)
Nothing exists. `cli.py` only has `run`. Compared with BaankNet, C1 has none of:
- daemon loop asking the API for runtime config (`active`, `nextRunAt`);
- checkpoint / resume. Discovery is ~150+ list pages at 60 s (about 2.5 h) held in memory, then
  ~1,400 detail pages at 10 s in the same process. A crash at hour 9 starts again from zero;
- SQS enqueue and the worker (sessions, leases, DLQ, completion);
- cancellation, run-complete with `isComplete` and the stale rule, exit codes from the shared run.

This is the "copy vs share the wiring" decision in `C1_DAEMON_WORKER_PLAN.md` (option B
recommended). It should land on top of the shared-runtime refactor, not as a copy.

### 2.2 The run can't talk to the API at all
`run.py:79-81` refuses anything but `INGESTION_SINK=local`, and `_default_sink_factory` passes
`scraper_credential=None` (`run.py:63`). **So no: C1 cannot do run-start, batches, assets or complete
against the API today.** (`create_batch_sink` itself supports http; the credential would come from
`C1_BANKEAUCTION_SCRAPER_CREDENTIAL` via `Settings.get_scraper_credential`.)

### 2.3 Asset upload is not wired
`assets.upload_assets` is called only from tests (`grep` shows no production caller). Local batches
carry NOTICE refs pointing at the zip URL with no storage. The worker must call it per record.

### 2.4 Supervisor
`config/scrapers.yaml` has no C1 entry. Setting `c1bankeauction: true` today would start
`run.py c1bankeauction worker` and `... daemon`, which `cli.py` rejects, so the supervisor would
crash-loop until the 5-restart budget stops **all** children, BaankNet included.

### 2.5 API registration (no code needed; data only)
Nothing in the API code is source-specific, so registration is three admin calls:
1. `POST /api/v1/sources` `{code, name, baseUrl}`. Suggest `code: "C1_BANKEAUCTION"`. The code is
   used (lower-cased) in S3 asset keys `ingestion/c1_bankeauction/...`; the record key prefix
   `C1BANKEAUCTION:` is independent (the API never checks one against the other).
2. `POST /api/v1/scrapers` for that source → issues the `ak_…` credential (store as
   `C1_BANKEAUCTION_SCRAPER_CREDENTIAL`).
3. `PATCH /api/v1/scrapers/:id` `{nextRunAt, scheduleIntervalSeconds}` (default 86,400 s).

Whether these rows already exist can only be checked in each environment's database.

### 2.6 One-off state check, staging full run, README/runbook, e2e evidence
None done. BaankNet has `BAANKNET_OPERATIONS_RUNBOOK.md` and `templates/BAANKNET_E2E_EVIDENCE.md`;
C1 has neither. Root `README.md` doesn't mention C1.

### 2.7 Doc drift
- `C1_NEXT_STEPS_PLAN.md:15-20` still lists state/address/title as not done (they are).
- Same file, A4 says "no conversion"; work order line 132 says "converted to sq ft".

## 3. Bugs and risks

| # | Sev | Conf | Where | Scenario |
|---|---|---|---|---|
| 1 | Med | High | `scraper.py:173-178` | Auctions with no state (the 20-auction / 1.4 % gap seen live) are never discovered, and the gap is only logged. The run still reports `complete`. The plan's "steward fallback" for no-state auctions isn't implemented, and the one-off check hasn't been run. Once stale review is on, a listing that drops out of every state filter would be marked stale while still live. |
| 2 | Med | High | `run.py:110,132` | "Capped" is detected by searching problem text for `"listing cap"`. A reworded message silently turns a capped run into `partial`, or a real problem containing those words into `limited`. Use a flag on `DiscoveryResult`. |
| 3 | Med | High | `assets.py:49-57` (+ shared hash) | A transient NIT download failure drops the notice and the record goes out without it. Documents feed the listing hash, so a blip creates a false CHANGED observation and a candidate missing its notice (same class as BaankNet bug 12). |
| 4 | Low-Med | High | `mapping.py:216-217`, `formats.py:12` | `emd_deadline_at` falls back to the listing's date-only `bid_last_date`. A `date` serialises as `T00:00:00Z` = 05:30 IST at the start of that day, about 18 h before the real end-of-day deadline. Detail pages normally have the full time; this hits only when that field is missing. |
| 5 | Low | Med | `paging.py:38-56` | A leaf short by malformed rows (`ListingPage.malformed_count`, never checked) triggers a full second pass of the leaf (up to 100 extra list pages at 60 s) before reporting. Report malformed rows directly. |
| 6 | Low | Med (suspect) | `address.py:74-77` | The PIN regex accepts any 6-digit number after a letter + space, so "Rs 250000 only" or "Survey 560001" can be taken as the PIN. Only fixture-tested. |
| 7 | Low | Med (suspect) | `documents.py:72,84` | The total-size check uses header sizes (which can lie); each file is capped at 25 MB but up to 50 files are held in memory, so a hostile zip can use ~1.25 GB. Count real bytes read against `MAX_TOTAL_UNCOMPRESSED`. |
| 8 | Low | High | shared `serializer.py:35` | Auction status is only SCHEDULED/DRAFT; C1 doesn't map a source status at all. Not C1-specific. |
| 9 | Info | High | `mapping.py:206` | Record key = event no. A re-auction of the same property is a new event, so a new source listing; API duplicate matching must group them, and the old event goes stale when it closes. Intended per plan A6; worth stating in the runbook. |

Checked and fine:
- Zip-slip is safe (`PurePosixPath(...).name`).
- Bid dates are IST and are converted to UTC correctly (`mapping.py:98-109`). The fixture format `19 Oct 2026 10:30` matches.
- Price split terminates: it halves to a single price and marks it `capped`. The band check rejects gaps and overlaps, and a leaf-sum mismatch becomes a problem.
- Wrapped offsets (page 1 returned again) are detected.
