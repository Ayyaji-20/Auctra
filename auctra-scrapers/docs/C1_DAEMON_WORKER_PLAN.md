# C1 Bankeauctions: daemon + worker plan

> **Superseded (8 Nov 2026).** C1 now has its own daemon and listener on the shared black boxes, not
> on BaankNet's wiring. See [ADDING_A_SOURCE.md](ADDING_A_SOURCE.md) and
> [C1_OPERATIONS_RUNBOOK.md](C1_OPERATIONS_RUNBOOK.md). Kept for the decision history; paths such as
> `scrapers/workers/` and `scrapers/crawl/` below no longer exist.

Goal: run C1 as a service next to BAANKNET with **one command** (`python run.py scrapers`), using the
shared runtime and writing as little C1-only code as possible. For review with Anusha before any code.

## 1. How BAANKNET runs today (checked in code)

```
supervisor (config/scrapers.yaml: baanknet: true)
 ├─ run.py baanknet worker   ← started first, always on
 └─ run.py baanknet daemon

DAEMON (every 5 min)
 1. ask the API "should I crawl now?"          GET /ingestion/me  (schedule set per source in auctra-api)
 2. start or resume a crawl run                POST /ingestion/runs   → checkpoint file on disk
 3. discover listings, page by page
 4. for each new listing: write it to the checkpoint first, then send one SQS message
    (PropertyWorkItem: clientRunId, propertyDetailId, page, listing row)
 5. at the end: seal the checkpoint ledger, send an "enumeration complete" message
    (the daemon never completes the run)

WORKER (always on)
 6. take messages, open a session for that run (re-attaches to the same API run)
 7. per listing: fetch detail → map → upload files → add to batch → POST /runs/{id}/batches
 8. when idle: if enumeration is done AND every enqueued listing has an outcome AND all batches
    are accepted → POST /runs/{id}/complete (isComplete, counts) → checkpoint "completed"
```

Stale listings: the API may mark unseen listings stale **only** when a run completes with
`isComplete=true`. Anything partial is sent as `isComplete=false`.

## 2. What's shared and what isn't

| Part | Where | For C1 |
|---|---|---|
| Daemon loop, runtime config, schedule | `scrapers/base/` | **Use as is** |
| Worker loop, sessions, message handling, completion | `scrapers/workers/` (~2,300 lines) | **Use as is** |
| SQS queue, work item format | `scrapers/workqueue/` | **Use as is** |
| Checkpoints, cancellation, handoff, batch sinks | `scrapers/crawl/`, `handoff/`, `sinks/` | **Use as is** |
| Batching, serialiser, asset uploader | `ingestion/` | **Use as is** |
| **Wiring that connects these for one source**: crawl lifecycle, run identity, sink/queue wiring, resume policy, daemon/worker entry points, `open_worker_session` | `scrapers/sources/baank_net/` (`run/*`, `daemon.py`, `worker.py`, `checkpoint_policy.py`, part of `scraper.py`), ~1,500 lines | **~85% generic, but typed against `BaankNetScraper`** |

Truly BAANKNET-specific inside that wiring: the scraper class, its page-based `discover`, its listing
ref type, `SOURCE_LISTING_PREFIX`, the `"baank_net"` credential name and CDN headers.

## 3. The main decision for Anusha: copy or share the wiring?

### Option A: copy the wiring into `c1_bankeauction/`
- **Pros:** BAANKNET isn't touched at all; quickest to start.
- **Cons:** ~1,200 lines duplicated. Every fix to completion, resume or cancellation has to be made twice,
  and the copies drift apart. The 3rd source copies again.

### Option B (recommended): move the generic wiring into `scrapers/runtime/`, then use it from both sources
- A small `SourceAdapter` interface holds the only things that differ per source:

  ```python
  class SourceAdapter(Protocol):
      source_name: str                       # "baank_net" / "c1_bankeauction"
      checkpoint_dir: Path
      def crawl_scope(self) -> JsonObject: ...
      def run_start_scope(self) -> JsonObject: ...
      def discover(self, *, start_page, on_page_listings, on_page_accepted) -> Discovery: ...
      def process_listing(self, listing: JsonObject, item_id: str, page: int) -> AuctionSubmission | None: ...
      def asset_uploader(self, sink) -> RecordAssetUploader | None: ...
  ```
- The shared `run_daemon(adapter)`, `run_worker(adapter)` and `open_worker_session(adapter, …)` are the
  existing BAANKNET functions, **moved, not rewritten**.
- **Done in two steps, so it's safe:**
  1. **Pure move + rename for BAANKNET only.** No behaviour change. BAANKNET's existing tests (incl. the
     976-line worker test and the e2e test) must pass **unchanged**. Separate MR, reviewed on its own.
  2. **C1 adapter** (~250 lines) on top.
- **Pros:** one copy of the hard parts (completion, resume, cancellation, crash recovery). Each new source
  is an adapter. Fixes land once.
- **Cons:** touches BAANKNET code (moved, not changed), so step 1 needs a careful review.

**Ask Anusha:** A or B? If B, is a separate "move only" MR first OK with her?

## 4. C1 adapter: what it does

| Adapter piece | C1 implementation |
|---|---|
| `discover` | Today's `C1Scraper.discover`, emitting work as it goes. **Page = state number in crawl order (1–36)**, because the checkpoint model is page-based. After each state: enqueue its rows, then mark that "page" done. A restarted daemon resumes at the next state, not from scratch. |
| Work item | `propertyDetailId` = **product ID** (detail URL + NIT Referer). `listing` = the list row (event no., product ID, bank, prices, city, **state**, category, sub category, description, bid last date). The worker never refetches the list. |
| `process_listing` | Rebuild the row → `process(row)` (detail page at 10 s pace) → mapping → **`assets.upload_assets`** (NIT PDFs, Option A) → record. Gold / unmappable → `None` with the reason logged (shared code records it as `UNMAPPABLE_RECORD`). |
| `crawl_scope` / `run_start_scope` | `{"source": "c1_bankeauction", "crawl": "all-states"}` (+ cap in development) |
| Completion | Shared rule, same as BAANKNET: `isComplete=true` only if discovery had no problems and no cap, and every listing has an outcome. |
| Pacing | 60 s list pages (daemon), 10 s detail pages and NIT zips (worker), **1 worker**. |

Also needed:
- `cli.py`: `daemon` and `worker` subcommands next to `run`.
- `config/scrapers.yaml`: `c1bankeauction: true`. The key must be the registry key, without the underscore.
- `C1Config`: add `submit_incomplete_records` (the worker session reads it).
- Tests: `tests/conftest.py` patches BAANKNET's queue wiring for in-memory SQS; the shared runtime gets one
  patch point for every source.

## 5. Environment (per deployment)

| Setting | C1 value |
|---|---|
| `C1_BANKEAUCTION_SCRAPER_CREDENTIAL` | its own `ak_…` key (backend registration) |
| `C1_BANKEAUCTION_SQS_QUEUE_NAME` | default `auctra-c1-bankeauction-properties`, plus a `…-dlq` queue |
| Output / checkpoints | `output/c1_bankeauction/…` (separate from BAANKNET) |
| `INGESTION_SINK=http`, `AUCTRA_API_BASE_URL` | shared with BAANKNET |

**Dependency:** the daemon asks the API for its schedule (`/ingestion/me`) with the C1 credential, so
C1 must be **registered in at least a local auctra-api** before the daemon can be tested end to end.
Unit tests don't need it.

## 6. Open questions

| # | Question | Who | Proposal |
|---|---|---|---|
| Q1 | Copy (A) or share (B) the wiring? | Anusha | **B**, with a move-only MR first |
| Q2 | `INGESTION_RUN_MODE` is one setting for all sources (default TARGETED). C1 crawls everything, which is closer to INVENTORY. Should mode be per source? | Anusha | Per-source mode in source config, defaulting to the global one |
| Q3 | BAANKNET uploads a "source snapshot" (raw listing JSON) per record. Should C1 send one (list row + detail fields)? | Anusha | Yes: cheap, and it helps debugging and review |
| Q4 | A full C1 discovery takes ~3 h (36 state counts + ~150 pages, 60 s each). Fine for the daemon to hold the run that long? | Anusha | Yes: pause/cancel is checked between states |
| Q5 | Register C1 in local auctra-api for testing | Satyam | Needed before the end-to-end test |

## 7. Order of work

1. **(If B)** Move-only MR: `scrapers/runtime/` + BAANKNET adapter, with BAANKNET tests unchanged and green.
2. C1 adapter: discovery by state as pages, `process_listing` with NIT upload, CLI `daemon`/`worker`, config.
3. Tests:
   - daemon: enqueues every state's rows and the enumeration-complete marker, and resumes at the next state;
   - worker: processes items, skips gold, uploads NIT, completes the run with the right counts;
   - both: in-memory queue + fake API.
4. Local end-to-end: local auctra-api (C1 registered) + LocalStack SQS + `python run.py scrapers` with both
   sources on, checking they don't interfere (queues, checkpoints, credentials).
5. Staging full run (incl. the one-off state check from the next-steps plan), README, MR.
