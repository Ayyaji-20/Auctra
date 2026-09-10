# Auctra Scrapers

Collection of scrapers for extracting auction data, pre-processing, and dispatching to the API.

## Project structure

```
auctra-scrapers/
├── config/                 # App settings (.env) + supervisor toggles
│   ├── settings.py
│   └── scrapers.yaml       # Which sources `python run.py scrapers` starts
├── models/                 # Shared data shapes returned by every scraper
│   └── auction.py          # AuctionSubmission, PropertySubmission, Address, ...
├── scrapers/
│   ├── base/               # BaseScraper framework (shared by all sources)
│   │   ├── base_scraper.py
│   │   ├── daemon.py       # Daemon state machine + dispatch (all sources)
│   │   ├── daemon_config.py  # Poll interval, checkpoint max age
│   │   ├── runtime_config.py # GET /me policy: status, nextRunAt, interval
│   │   └── exceptions.py   # ScrapeError, CrawlPausedError
│   ├── supervisor/         # One-command process supervisor (daemon + worker)
│   ├── sinks/              # Batch output sinks (local JSON, ingestion API, factory)
│   ├── handoff/            # Recoverable batch submission with retries (#13)
│   └── sources/            # One self-contained package per source
│       └── baank_net/      # config, constants, models, parsing, mapping, scraper
├── services/               # Outbound API clients
│   └── auctra_api/         # Auctra API: auth, transport, ingestion service
├── utils/                  # HTTP client, rate limiter, logging, JSON types
│   └── asset_mime.py       # MIME/filename inference for documents and photos
├── ingestion/
│   ├── assets/             # Presigned S3 upload orchestration (mint → PUT → complete)
│   └── v1/                 # Wire serializer for API ingestion contract (#12)
├── contracts/ingestion/v1/ # Pinned manifest checksum (#12)
├── tests/                  # pytest suite (mirrors the package layout)
│   ├── fixtures/baanknet/  # Redacted BAANKNET listing fixtures (issue #4)
│   ├── ingestion/
│   │   ├── assets/         # Asset upload orchestration tests
│   │   └── v1/             # Offline wire contract tests (#12)
│   └── scrapers/sources/baank_net/  # BaankNet tests + shared test helpers
├── docs/                   # Repository documentation (source contracts, runbooks)
├── .env.example            # Template for environment variables
└── requirements.txt
```

| Path | Purpose |
|------|---------|
| `config/settings.py` | Source-agnostic app settings (.env): HTTP, ingestion, checkpoints |
| `config/scrapers.yaml` | Operator toggles for `python run.py scrapers` (which sources to start) |
| `scrapers/supervisor/` | Parent process that starts each enabled source's daemon and worker |
| `scrapers/sources/baank_net/config.py` | BaankNet launch scope, pagination, pacing, and credential (edit in file) |
| `models/auction.py` | Normalized output every scraper must produce |
| `scrapers/base/` | Auth, HTTP, rate limiting, logging, validation — children only parse |
| `scrapers/sources/` | One package per source; each owns its config, parsing, and mapping |
| `scrapers/handoff/` | Page-level batch handoff with bounded retries and checkpoint gating (#13) |
| `scrapers/sinks/` | Batch handoff targets and the `INGESTION_SINK` factory |
| `services/auctra_api/` | Auctra API client: credentials, transport, ingestion endpoints |
| `scrapers/base/daemon.py` | Shared daemon loop; sources supply only a `run_crawl` callback |
| `scrapers/sources/baank_net/record_mapper.py` | Pure listing → `AuctionSubmission` mapping (no HTTP, no logging) |
| `scrapers/sources/baank_net/discovery_state.py` | Discovery summary serialization and resume parsing |
| `utils/http_client.py` | Retries, backoff, JSON and text/HTML responses |
| `utils/asset_mime.py` | MIME type and filename inference for scraped assets |
| `utils/datetime_utils.py` | Single place for ISO-8601 parsing and UTC normalization |
| `tests/conftest.py` | Shared pytest fixtures (e.g. test `Settings`) |
| `tests/fixtures/baanknet/` | Redacted BAANKNET parser fixtures; see [tests/fixtures/baanknet/README.md](tests/fixtures/baanknet/README.md) |
| `docs/` | Source + ingestion contracts (see [docs/README.md](docs/README.md)) |
| `docs/INGESTION_CONTRACT_V1.md` | Scraper↔API ingestion v1 freeze (issue #12) |
| `ingestion/assets/` | Presigned S3 upload flow for documents, photos, and source snapshots |
| `ingestion/v1/` | Python → camelCase wire serializer and contract validation |
| `contracts/ingestion/v1/manifest.pin.json` | Pinned API manifest checksum |

## Getting started

### Prerequisites

- Python 3.9+
- git

### Installation

**1. Clone the repository**

```bash
git clone https://gitlab.com/auctra/auctra-scrapers.git
cd auctra-scrapers
```

**2. Create and activate a virtual environment**

Mac/Linux:

```bash
python -m venv .venv
source .venv/bin/activate
```

Windows (PowerShell) — use the `py` launcher if `python` is not on PATH:

```powershell
py -m venv .venv
.venv\Scripts\activate
```

**3. Install dependencies**

```bash
pip install -r requirements.txt
```

**4. Environment variables**

Mac/Linux:

```bash
cp .env.example .env
```

Windows (PowerShell):

```powershell
Copy-Item .env.example .env
```

Configure globals and per-scraper values in `.env`:

- `SCRAPER_REQUEST_DELAY_SECONDS` — default pause between HTTP requests for all scrapers (seconds)
- `{SCRAPER_NAME}_API_KEY` — optional/required per source (see `requires_api_key`)
- `{SCRAPER_NAME}_REQUEST_DELAY_SECONDS` — optional per-scraper delay override (seconds)

Example: a child with `scraper_name = "bank_a"` uses `BANK_A_API_KEY` and optionally `BANK_A_REQUEST_DELAY_SECONDS`.

### Running a source

**Shortest (recommended):** from `scrapers/sources/baank_net/`:

```powershell
cd scrapers\sources\baank_net
py run.py
```

**From repo root** (same entrypoint, path is set up in `run.py`):

```powershell
py scrapers\sources\baank_net\run.py
```

**Optional global shortcut** after editable install:

```powershell
pip install -e .
baank-net
```

**Standard Python module form** (same behavior):

```powershell
py -m scrapers.sources.baank_net
```

`run.py` and `cli.py` live with the source; `scraper.py` is the scraper class only.
BaankNet settings are in `scrapers/sources/baank_net/config.py`.

### Running tests

With the virtual environment activated, from the project root:

```bash
pytest
```

Or:

```bash
python -m pytest
```

Ingestion contract v1 tests (issue #12) need the API contract package on disk:

- Default: sibling checkout `../auctra-api/contracts/ingestion/v1`
- Or set `AUCTRA_API_CONTRACTS` to that folder

```bash
pytest tests/ingestion/v1 -q
```

Pinned checksum: see [`contracts/ingestion/v1/manifest.pin.json`](contracts/ingestion/v1/manifest.pin.json).  
Full contract rules: [docs/INGESTION_CONTRACT_V1.md](docs/INGESTION_CONTRACT_V1.md).

**CI note:** clone/cache `auctra-api` at the commit that matches the pin, set `AUCTRA_API_CONTRACTS`, then run `pytest`.

Live API tests are opt-in and skipped by default:

```bash
AUCTRA_API_BASE_URL=http://localhost:3000 \
pytest -m integration
```

Set `BAANK_NET_SCRAPER_CREDENTIAL` in `.env` before running integration tests.

Crash/replay/recovery integration tests (issue #15; mocked HTTP, no live BAANKNET):

```bash
pytest tests/scrapers/sources/baank_net/test_recovery_integration.py -q
```

## BaankNet discovery (issues #2 / #8)

Scraper that walks [baanknet.com](https://baanknet.com) listing pages and writes a discovery summary JSON locally.

### Run the scraper

From the BaankNet source folder:

```powershell
cd scrapers\sources\baank_net
py run.py
```

Or from the project root:

```powershell
py scrapers\sources\baank_net\run.py
```

### Output

- Per-run output file: `output/baank_net/discoveries/{clientRunId}.json` (gitignored); slim index of `listingRefs` + run metadata, rewritten after each accepted page
- All BaankNet artifacts are grouped below `output/baank_net/`: `discoveries/`, `checkpoints/`, `runs/`, and (local sink only) `batches/`
- Resuming a run reuses that run's JSON file; starting a new run creates a new file and preserves previous run output
- Includes `listingRefs` and run metadata (`runMode`, `runState`, `isComplete`, `stopReason`, `durationSeconds`, `pagesVisited`, `duplicatesSkipped`, `visitedDiscoveryStates`, `paginationLoopDetected`). Raw listing bodies are not stored here; they travel on SQS.
- `runMode` is `RUNNING` during a crawl, `ABORTED` after `Ctrl+C`, `FAILED` after an error, and `COMPLETE` only after source termination
- Same-run dedupe uses an in-memory seen set keyed `BAANKNET:{propertyDetailId}`; it resets on the next run
- Local/dev with a page bound (`end_page` or `max_pages`) in source config → `LIMITED` / `isComplete: false`
- Interrupted or failed crawls retain the last accepted pages in the output JSON
- Full crawl (no `end_page` or `max_pages`) until source termination → `COMPLETE` / `isComplete: true`
- Also returns normalized `AuctionSubmission` objects through `BaseScraper.run()` for validation

### Configuration

All BaankNet settings live in `scrapers/sources/baank_net/config.py` (`BaankNetConfig`).

| Field | Default | Meaning |
|---|---|---|
| `city_id` | `3974` | City filter (`None` = no city filter) |
| `city_name` | `"Bengaluru"` | Label in discovery JSON / run-start scope |
| `bank_id` | `11` | Bank filter (`None` = no bank filter) |
| `bank_name` | `"Union Bank of India"` | Label in discovery JSON / run-start scope |
| `start_page` | `1` | **Start page** (1-based). First listing page to request. |
| `page_size` | `25` | **Listings per page**. |
| `end_page` | `None` | **End page** (inclusive). Stop after this page number. Prefer this for “pages 1–10” style runs. |
| `max_pages` | `None` | **Max pages to visit** from `start_page` (count-based cap). Set `end_page` *or* `max_pages`, not both. |
| `listing_request_delay_seconds` | `60.0` | Minimum pause between listing-page requests; jitter is added on top |
| `detail_request_delay_seconds` | `12.0` | Minimum pause between detail/property-detail requests; jitter is added on top |
| `jitter_min_seconds` | `0.3` | Extra random pause added on top of the base delay |
| `jitter_max_seconds` | `1.2` | Upper bound for the random pause |
| `batch_size` | `None` (uses `INGESTION_BATCH_SIZE`) | Batch size this source asks for |
| `output_dir` | `"output/baank_net"` | Root directory for all BaankNet artifacts |

**Pagination examples** (in `config.py`):

| Goal | Config |
|---|---|
| Pages 1–10, 25 listings per page | `start_page=1`, `end_page=10`, `page_size=25` |
| Start at page 5, stop at page 10 | `start_page=5`, `end_page=10`, `page_size=25` |
| Visit only the first page (dev trial) | `start_page=1`, `max_pages=1`, `page_size=5` |
| Full production crawl | `start_page=1`, `page_size=25` — leave `end_page` and `max_pages` unset |

Secrets (`BAANK_NET_SCRAPER_CREDENTIAL`) stay in `.env`, not in this file.

Effective pause per request: tier delay + random(`jitter_min_seconds`, `jitter_max_seconds`) — listing ~**60.3–61.2s**, detail ~**12.3–13.2s**. Every mapped listing always calls the detail and property-detail APIs (document URLs stored in `documents[]`; S3 upload deferred).

Example: local trial of one page with 5 listings — set `page_size=5` and `max_pages=1` (or `end_page=1`) in `config.py`, then:

```bash
py run.py baanknet
```

## Scheduled run-to-completion

Production scheduling is the long-running supervisor (`python run.py scrapers`), not cron. The `run` command is a local one-shot for tests and the JSON sink.

```bash
# Local one-shot
python run.py baanknet run

# Auto-resume a fresh in-scope checkpoint (< 24h), or start new
python run.py baanknet run

# Resume a specific run
python run.py baanknet run --resume <clientRunId>

# Backward compatible alias
python run.py baanknet --once
```

Before any BaankNet HTTP work, the command:

1. Validates settings and scope (`run_preflight`)
2. For HTTP sink: checks API `/me` — exits without crawling if disabled or before `nextRunAt`
3. Auto-resumes a matching checkpoint when `--resume` is omitted
4. Runs the existing crawl pipeline once (`scrape()`), then exits

### Exit codes

| Code | Meaning |
|------|---------|
| `0` | Success — crawl finished and finalized |
| `1` | Runtime failure — scrape or batch handoff error |
| `2` | Configuration failure — invalid settings before crawl |
| `3` | Partial — paused by policy; checkpoint preserved |
| `4` | Skipped — disabled or not yet due; no crawl started |
| `130` | Interrupted — signal received; checkpoint preserved |

See [docs/BAANKNET_RUN_COMMAND.md](docs/BAANKNET_RUN_COMMAND.md) for operator examples.

### Run summaries

Every crawl emits a start and final summary with the same `clientRunId`:

- **File:** `output/baank_net/runs/{clientRunId}/crawl-run-summary.json`
- **Logs:** `Run started:` / `Run summary:` one-liners with pages, discovered, submitted, failure category, and checkpoint
- **Failure categories:** `source`, `parsing`, `validation`, `backend` (or `none` for success/partial)

See [docs/BAANKNET_RUN_SUMMARIES.md](docs/BAANKNET_RUN_SUMMARIES.md).

### Operations runbook (#20)

Setup, monitoring, recovery, E2E verification, and troubleshooting:

[docs/BAANKNET_OPERATIONS_RUNBOOK.md](docs/BAANKNET_OPERATIONS_RUNBOOK.md)

**Offline proof (required before live E2E):**

```powershell
pytest tests/ingestion/v1 -q
pytest tests/scrapers/sources/baank_net/test_recovery_integration.py -q
pytest tests/scrapers/sources/baank_net/test_e2e_reconcile.py -q
```

**Controlled API smoke** (staging credentials; skipped by default):

```powershell
$env:AUCTRA_API_BASE_URL="http://localhost:3000"
$env:BAANK_NET_SCRAPER_CREDENTIAL="ak_..."
pytest -m integration tests/integration/test_live_ingestion.py -q
```

**Optional live BAANKNET E2E** (never default CI):

```powershell
$env:BAANKNET_E2E="1"
pytest -m integration tests/integration/test_baanknet_e2e.py -q
```

**Dev vs production:** set `INGESTION_RUN_MODE=DEVELOPMENT` with page caps for POC runs (`isComplete=false`). Production inventory runs use `TARGETED` with no `end_page` / `max_pages` — preflight rejects that mismatch.

## Production daemon and worker (HTTP sink)

```bash
python run.py scrapers
```

From a virtualenv this works on Windows, macOS, and Linux. On Windows without `python` on PATH, use `py run.py scrapers`.

Toggle sources in `config/scrapers.yaml`. API `ACTIVE` / `DISABLED` remains the schedule switch.

```bash
python run.py scrapers --dry-run
```

| Command | Role |
|---|---|
| `python run.py scrapers` | Start daemon + worker for each enabled source |
| `python run.py baanknet daemon` | Debug: `GET /me` → discover → enqueue |
| `python run.py baanknet worker` | Debug: poll SQS → details/assets → batches |
| `python run.py baanknet run` | Local one-shot for tests / local JSON sink |

Run **one worker** per queue. If a child exits, the supervisor stops the others and exits non-zero. Schedule stays in the API (`nextRunAt`). Do not cron scrape times.

```bash
# Local one-shot (not the production topology)
python run.py baanknet run
python run.py baanknet --once
```

### Runtime policy

| Source | Field | Default | Role |
|---|---|---|---|
| API `GET /me` | `status` | — | `ACTIVE` required to crawl; `DISABLED` → wait |
| API `GET /me` | `nextRunAt` | `null` | Earliest time to start/resume; `null` = no run scheduled |
| API `GET /me` | `scheduleIntervalSeconds` | `86400` | After a **complete** crawl, API advances `nextRunAt` |
| Base scraper / app settings | `daemon_polling_interval_seconds` | `300` | Sleep between config polls while waiting |
| Base scraper / app settings | `daemon_checkpoint_max_age_hours` | `24` | Expired checkpoints are ignored; fresh crawl starts |

While waiting (inactive, before `nextRunAt`, or when `/me` is unreachable), the daemon sleeps `daemon_polling_interval_seconds` and re-fetches `/me`. During a crawl, status is re-checked **after each page** (at checkpoint); if disabled, the current page finishes and the crawl pauses.

### Daemon states

`scrapers/base/daemon.py` owns the loop for every scraper; sources only supply a `run_crawl` callback.

| State | Entered when | Handler does |
|---|---|---|
| `SHUTDOWN` | SIGINT/SIGTERM received | Exit the loop |
| `WAIT_CONFIG_ERROR` | `/me` fetch raised | Log, sleep one poll interval |
| `WAIT_INACTIVE` | `status != ACTIVE` | Log, sleep one poll interval |
| `WAIT_SCHEDULE` | `nextRunAt` is null or `now < nextRunAt` | Log, sleep one poll interval |
| `RUN_CRAWL` | Active and `now >= nextRunAt` | Run one crawl; back off on recoverable failure |

Deploy with **systemd** (`Restart=always`) to keep the process alive — do not use cron for run times; the API schedule drives when to crawl.

## Bounded batches and local sink (issue #6)

Production enumerates in the **daemon** and submits batches from the **worker**. `scrape()` is the local/test helper that enumerates and drains in one process. Mapped listings are serialized to the v1 wire format and flushed in **bounded batches**. Batch files are written locally for dev and contract validation; HTTP sink is used when `INGESTION_SINK=http`.

### Batch output layout

```
output/baank_net/batches/{clientRunId}/
├── batch-0001.json      # local wrapper: metadata + inner `request` (wire batch body)
├── batch-0002.json
└── run-summary.json     # batchCount, submittedRecordCount, lastSequence, paths
```

The inner `request` object validates against the API `batch.request.json` schema (`contractVersion`, `batchId`, `sequence`, `records` only). Local metadata (`sourceName`, `clientRunId`, `idempotencyKey`, `runState`, etc.) lives in the wrapper file and `run-summary.json`.

Inject a custom sink in tests or M3 integration via `BaankNetScraper(settings, batch_sink_factory=...)`. The factory receives `clientRunId` and must return any object implementing `BatchSink`.

### Batch configuration

| Variable | Default | Meaning |
|---|---|---|
| `INGESTION_BATCH_SIZE` | `10` | App-wide default batch size (prefer 10–20 in production) |
| `INGESTION_BATCH_MAX_WAIT_SECONDS` | `10` | Flush a partial batch after this many seconds (`0` disables) |
| `BAANK_NET_BATCH_SIZE` | unset | Source-owned override (`BaankNetConfig.batch_size` in `config.py`) |
| `INGESTION_BATCH_OUTPUT_DIR` | `output/batches` | Default root for sources without a source-owned output directory |

Effective batch size is `min(configured, 100)` — the frozen v1 contract limit (`maxBatchRecords`). Each batch body must also stay within `maxBodyBytes` (1 MiB). Batches flush when **full** or when a partial buffer has been open for `INGESTION_BATCH_MAX_WAIT_SECONDS` (and on worker idle / graceful shutdown).

After each discovery page, any **partial batch** (fewer than `INGESTION_BATCH_SIZE` records) is flushed and submitted before the checkpoint advances, so records are not held only in memory until the buffer fills. On resume, the scraper aligns its next batch sequence with the API's `lastAcceptedSequence` when the server is ahead of the local checkpoint.

Example: two batches of 5 from a 10-record page:

```bash
Set `page_size=10`, `max_pages=1`, and `batch_size=5` in `scrapers/sources/baank_net/config.py`, then:

```bash
INGESTION_BATCH_SIZE=5 py run.py baanknet
```

## Crawl checkpoints and resume (issue #10)

The **daemon** persists a **durable checkpoint** after each discovery page is enqueued. The **worker** persists accepted property IDs next to that checkpoint (`{clientRunId}.processed.json`) so a restart does not re-upload already accepted listings. Checkpoints survive process crashes; on success the checkpoint is retained with `status: completed` for audit and cleanup. **Ctrl+C / kill** leaves the checkpoint active so you can resume with the same `clientRunId`. `scrape()` uses the same files for local combined runs.

### Checkpoint layout

```
output/baank_net/checkpoints/{clientRunId}.json
```

Each file records `nextPage`, `lastCompletedPage`, `lastAcceptedBatchSequence`, crawl scope, contract version, `runStartedAt`, and `crawlRunId` (set once the API accepts the run start). Resume is allowed only when scope and contract version still match the current configuration.

`runStartedAt` is written once and reused on every resume, so the run-start request replayed to the API is byte-identical and returns the same `crawlRunId` instead of an idempotency conflict.

### Checkpoint configuration

| Variable | Default | Meaning |
|---|---|---|
| `INGESTION_CHECKPOINT_DIR` | `output/checkpoints` | Default root for sources without a source-owned output directory |
| `INGESTION_RESUME_CLIENT_RUN_ID` | unset | Resume a partial run with the same run id and batch idempotency keys |

**Resume a partial run** (pass the `clientRunId` from logs or the checkpoint file):

```powershell
py run.py baanknet fca08d73-4c94-4227-a289-070b15111262
```

Or use the checkpoint tool:

```powershell
py -m tools.checkpoints resume --run-id <clientRunId> --source baanknet
```

For a **new run**, omit the id (and clear any leftover env var):

```powershell
Remove-Item Env:INGESTION_RESUME_CLIENT_RUN_ID -ErrorAction SilentlyContinue
py run.py baanknet
```

Inject a custom store in tests via `BaankNetScraper(settings, checkpoint_store_factory=...)`.

### Checkpoint administration

Checkpoint files are retained instead of being deleted automatically. The
cross-platform `checkpointctl` tool is dry-run by default:

```powershell
py -m tools.checkpoints list --source baanknet
py -m tools.checkpoints inspect --run-id <clientRunId> --source baanknet
py -m tools.checkpoints validate --source baanknet
py -m tools.checkpoints purge --source baanknet --status completed --older-than 30d
py -m tools.checkpoints purge --source baanknet --status completed --older-than 30d --apply
py -m tools.checkpoints archive --run-id <clientRunId> --source baanknet --apply
py -m tools.checkpoints restore --archive output/archives/<clientRunId>.zip
py -m tools.checkpoints quarantine --source baanknet --apply
py -m tools.checkpoints cleanup-temp --older-than 1d --apply
py -m tools.checkpoints stats --source baanknet
```

Use `checkpointctl` instead of `py -m tools.checkpoints` after
`pip install -e .`. Destructive commands require `--apply`.

## Ingestion API submission (issue #11)

`INGESTION_SINK` selects where batches go. `local` (default) writes JSON files; `http` submits to the Auctra API through `services/auctra_api/`.

With `INGESTION_SINK=http`, each `scrape()`:

1. Starts a crawl run (`POST /api/v1/ingestion/runs`), keyed by `clientRunId`, and stores the returned `crawlRunId` on the checkpoint.
2. Submits each bounded batch (`POST /api/v1/ingestion/runs/{crawlRunId}/batches`) with `Idempotency-Key: {clientRunId}:{sequence}`.
3. Advances the checkpoint only after every batch for that page is accepted by the API.
4. On normal crawl end, reports run completion (`POST .../complete`) with discovery counts and `isComplete` (#13).

Batch size is the stricter of `INGESTION_BATCH_SIZE` and the server-advertised `maxBatchRecords`. Requests are validated against the pinned request schemas before they are sent, and responses against the pinned response schemas before they are trusted.

### Ingestion API configuration

| Variable | Default | Meaning |
|---|---|---|
| `INGESTION_SINK` | `local` | `local` JSON files or `http` API submission |
| `AUCTRA_API_BASE_URL` | unset | API base URL; required for `http` |
| `BAANK_NET_SCRAPER_CREDENTIAL` | unset | BaankNet ingestion key; required for `http` |
| `INGESTION_RUN_MODE` | `TARGETED` | `INVENTORY`, `TARGETED`, or `DEVELOPMENT` |
| `SCRAPER_VERSION` | `dev` | Reported as `scraperVersion` on run start |
| `HTTP_TIMEOUT` / `HTTP_RETRIES` | `30.0` / `4` | Applied to API calls; only 408/425/429/5xx are retried |

```bash
INGESTION_SINK=http \
AUCTRA_API_BASE_URL=http://localhost:3000 \
py run.py baanknet
```

Set `BAANK_NET_SCRAPER_CREDENTIAL` in `.env` when using `INGESTION_SINK=http`.

Credentials come from `POST /api/v1/scrapers` on the API (admin only) and are shown once. They are never logged: `redact_secrets` masks both `Bearer …` and bare `ak_….…` tokens.

Failures raise typed errors from `services.auctra_api` (`ApiEnvelopeError` with `code`/`retryable`/`requestId`, `ApiTransportError`, `ApiResponseError`, `ApiContractError`). If the run cannot be opened, the crawl fails with `ScrapeError` and the checkpoint is preserved for resume.

## Recoverable batch handoff (issue #13)

Between the batch buffer and sink, `PageHandoffCoordinator` submits each page's batches with **bounded retries** and **durable-acceptance gating**:

- Retries use the **same idempotency key** (`{clientRunId}:{sequence}`) so replay is safe after transient failures.
- The checkpoint advances only after **every** batch for the page is accepted (local or HTTP sink).
- Retryable transport/API errors (408, 425, 429, 5xx) use exponential backoff with jitter; permanent errors (401, validation, idempotency conflict) fail immediately.
- On permanent HTTP handoff failure, the scraper reports `fail_run` to the API when using `INGESTION_SINK=http`.
- Exhaustion raises `HandoffError` with structured context (`clientRunId`, `page`, `batchId`, `sequence`, `attempt`) — no secrets in logs.

Handoff retries are separate from low-level `HTTP_RETRIES` on the transport; both can apply (transport retries first, then handoff retries the same batch).

### Handoff configuration

| Variable | Default | Meaning |
|---|---|---|
| `INGESTION_HANDOFF_MAX_ATTEMPTS` | `5` | Max submit attempts per batch (includes the first try) |
| `INGESTION_HANDOFF_BASE_DELAY_SECONDS` | `1.0` | Initial backoff delay between handoff retries |
| `INGESTION_HANDOFF_MAX_DELAY_SECONDS` | `30.0` | Cap on backoff delay |

Run completion uses `complete_run` when the crawl ends normally over HTTP (`isComplete` reflects discovery — `false` when `end_page` or `max_pages` is set in source config). Terminal handoff failures use `fail_run`.

## Property work queue (SQS)

### Queue policy (per source)

Each source owns its work queue. **Do not** use one global queue name in `.env` for all sources.

| Layer | Purpose | Example |
|---|---|---|
| **Source config** | Default queue for this source (committed) | `BaankNetConfig.sqs_queue_name` → `auctra-baanknet-properties` |
| **Per-source env override** | Rename queue per environment without code change | `BAANK_NET_SQS_QUEUE_NAME=auctra-baanknet-staging` |
| **Global `.env`** | AWS transport only (same for all sources) | `AWS_REGION`, `AWS_ENDPOINT_URL`, `SQS_VISIBILITY_TIMEOUT_SECONDS` |

**Runtime layout:** one daemon + one worker per enabled source ([`config/scrapers.yaml`](config/scrapers.yaml)). BaankNet daemon enqueues to the BaankNet queue; BaankNet worker consumes it. When you add Vijay Bank, give it its own `sqs_queue_name`, queue, daemon, and worker.

**Black box:** scraper code talks to [`PropertyWorkQueue`](scrapers/workqueue/base.py) (`enqueue_many` / `receive` / `delete`), not SQS directly. SQS lives in [`scrapers/workqueue/sqs.py`](scrapers/workqueue/sqs.py) only. Swapping to Redis/topics later means changing [`create_property_work_queue`](scrapers/workqueue/factory.py), not the daemon, worker, or processor.

**Shared queue rule:** use one queue for multiple sources only when every listener is interchangeable (same mapper, same message shape). BaankNet and other banks are **not** interchangeable — separate queues.

BaankNet property processing is **SQS-only**. Production splits discovery and processing:

- **daemon** walks listing pages and enqueues each listing (payload in the SQS message) plus a final `enumeration_complete` marker.
- **worker** polls SQS, maps/enriches records, uploads assets, submits batches, and reports run-complete when the marker is seen and the queue is idle.

`python run.py baanknet run` is a local/test helper that enumerates and drains in one process. Production is always daemon + worker.

### Flow

1. **Enumerate page** — fetch listing page; enqueue `{ clientRunId, propertyDetailId, discoveredOnPage, listing }`.
2. **Checkpoint enumeration** — advance `nextPage` after enqueue.
3. **Enumeration complete** — daemon enqueues a control message and sets `enumerationComplete` on the checkpoint. Workers do not need a shared disk to finish the run.
4. **Worker drain** — fetch details, map records, upload assets (HTTP sink), buffer batches, hand off to API.
5. **Run complete** — worker reports complete when the control message is processed, in-flight work is empty, and SQS looks idle.
6. **Resume** — daemon resumes from checkpoint `nextPage`; worker acks leftovers and ignores in-process duplicates.

Messages are deleted only after batch acceptance (property work) or after the control message is recorded. Handoff failures release in-flight leases so work is retried.

### SQS configuration

| Variable | Default | Meaning |
|---|---|---|
| `BaankNetConfig.sqs_queue_name` | `auctra-baanknet-properties` | BaankNet work queue name (source-owned default) |
| `BAANK_NET_SQS_QUEUE_NAME` | unset | Ops override for `sqs_queue_name` (staging/prod) |
| `AWS_REGION` | required | AWS region |
| `AWS_ENDPOINT_URL` | unset | Set to `http://localhost:4566` for LocalStack |
| `SQS_VISIBILITY_TIMEOUT_SECONDS` | `120` | Initial message visibility |
| `SQS_HEARTBEAT_INTERVAL_SECONDS` | `30` | Visibility extension interval |
| `SQS_WAIT_TIME_SECONDS` | `10` | Long-poll wait on receive |
| `SQS_MAX_MESSAGES_PER_RECEIVE` | `10` | Messages per receive (SQS cap is 10) |
| `SQS_BASE_BACKOFF_SECONDS` | `30` | Transient failure release delay base |
| `SQS_MAX_BACKOFF_SECONDS` | `300` | Cap on release delay |
| `SQS_FINAL_DRAIN_TIMEOUT_SECONDS` | `7200` | End-of-run queue drain timeout |
| `SQS_CIRCUIT_BREAKER_THRESHOLD` | `5` | Consecutive transient failures before abort |
| `SQS_EMPTY_RECEIVE_STREAK` | `3` | Empty receives before drain considers queue idle |

LocalStack for offline dev (see `.env.local.example`):

```bash
# Start LocalStack Desktop, then create queues once:
#   .\scripts\localstack\create-queues.ps1
# Copy .env.local.example → .env

py run.py baanknet run
```

Production AWS (see `.env.production.example`): leave `AWS_ENDPOINT_URL` unset; set region and IAM role or keys in `.env`. Queue name defaults in source config; override with `BAANK_NET_SQS_QUEUE_NAME` if needed. Do **not** set a global `SQS_QUEUE_NAME`.

Unit tests use an in-memory queue automatically (`tests/conftest.py`).

## Architecture

The system uses a common `BaseScraper` class in `scrapers/base/base_scraper.py` which provides:

- API endpoint configuration via child `ClassVar`s (`scraper_name`, `endpoint`)
- Per-scraper API key resolution (`.env` and OS/CI env), with optional `requires_api_key`
- Default Bearer auth (`build_headers` is overridable for other schemes)
- Separate query params (`build_params`) and POST JSON body (`build_payload`)
- Politeness / rate limiting (global + optional per-scraper override)
- Error handling, logging, and `AuctionSubmission` validation
- Source scrapers in `scrapers/sources/` implement `parse_response` (and optional hooks above)
