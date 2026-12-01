# Auctra Scrapers

Collection of scrapers for extracting auction data, pre-processing, and dispatching to the API.

## Quick setup on a new machine

Install first: Python 3.10+, Git, Docker Desktop (for LocalStack and the API). The commands below are for Windows PowerShell.

```powershell
git clone https://github.com/Ayyaji-20/Auctra.git
cd Auctra
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
Copy-Item .env.local.example .env
```

Then open `.env` and fill in your own values. The real `.env` is not in this repo because it holds credentials; `.env` is listed in `.gitignore` on purpose. Add at least:

```env
INGESTION_SINK=http
AUCTRA_API_BASE_URL=http://localhost:3000
BANKAUCTIONS_IN_SCRAPER_CREDENTIAL=ak_<keyId>.<secret>
INGESTION_RUN_MODE=DEVELOPMENT
AWS_ENDPOINT_URL=http://localhost:4566
AWS_ACCESS_KEY_ID=test
AWS_SECRET_ACCESS_KEY=test
AWS_REGION=ap-south-1
```

The scraper credential comes from the Auctra API database. Ask your team for it.

Before running, start LocalStack on port 4566 and the Auctra API on port 3000 (see Step 3 and Step 4 below). The scraper does not start them.

Run the bankauctions.in scraper:

```powershell
python -u run.py bankauctions_in
```

Crawl files go to `output/bankauctions_in/` (git-ignored). The API only accepts a crawl when the scraper is `ACTIVE` and its `nextRunAt` is in the past.

## Project structure

```
auctra-scrapers/
├── config/                 # App settings (.env) + per-source on/off (scrapers.yaml)
├── models/                 # Shared data shapes (AuctionSubmission, …)
├── utils/                  # Black boxes: HTTP + retry, pacing, JSON store, shutdown flag, dates
├── services/auctra_api/    # Black box: Auctra API client, runtime config client
├── ingestion/              # Black box: v1 serializer/validation/hashes, S3 asset uploader
├── scrapers/
│   ├── base/               # BaseScraper (fetch with pacing), schedule loop, exit codes
│   ├── workqueue/          # Black box: SqsQueue + run_consumer (receive, heartbeat, delete/retry/DLQ)
│   ├── sinks/              # Batch delivery: local JSON or HTTP
│   ├── supervisor/         # Starts listener + daemon per enabled source; isolates failures
│   └── sources/
│       ├── baank_net/      # BaankNet: site code + its own daemon, listener/, checkpoint, hand-off
│       └── c1_bankeauction/# C1: site code + its own daemon, listener, checkpoint, messages
├── tools/                  # checkpointctl and sample/inspect scripts
├── tests/                  # pytest (mirrors package layout); tests/support = fakes
└── docs/                   # Contracts and runbooks
```

**Rule:** shared code (everything outside `scrapers/sources/`) does one generic job, holds no run
state and makes no decisions; it never imports a source. Each source owns its run flow and never
imports another source (enforced by `tests/scrapers/test_architecture_boundaries.py`). Adding a
source: [docs/ADDING_A_SOURCE.md](docs/ADDING_A_SOURCE.md).

### Glossary

| Term | Role |
| --- | --- |
| **Daemon** | Per source: waits for the API schedule, discovers listings, enqueues them on the source's queue. |
| **Listener** | Per source: consumes its queue (via `run_consumer`), processes each listing, submits batches, completes the run. Old name: worker. |
| **Work queue** | One SQS queue + DLQ per source. |
| **Source** | One external site (BaankNet, C1) and everything about running it. |
| **Ingestion** | Builds the Auctra API payload (v1 contract). |
| **Handoff** | BaankNet's reliable batch submission to the backend. |

### Per-source policies

| Module | Owns |
| --- | --- |
| `scrapers/sources/baank_net/handoff/policy.py` | BaankNet batch handoff / API acceptance retry |
| `scrapers/sources/baank_net/listener/failure_policy.py` | BaankNet per-message failure (retry / DLQ / abort) |
| `scrapers/sources/baank_net/checkpoint_policy.py` | BaankNet checkpoint resume rules |
| `scrapers/sources/baank_net/run/policy.py` | BaankNet run-start behavior |
| `scrapers/sources/c1_bankeauction/listener.py` | C1 per-message outcomes, retries, run completion |
| `scrapers/sources/c1_bankeauction/daemon.py` | C1 run start/resume, discovery, max run age |

Key paths: [`config/settings.py`](config/settings.py) (`.env`), [`config/scrapers.yaml`](config/scrapers.yaml) (enable sources), [`scrapers/sources/baank_net/config.py`](scrapers/sources/baank_net/config.py) (filters, pacing, pagination). Full index: [docs/README.md](docs/README.md).

## Local development (step-by-step)

End-to-end for **Mac/Linux** and **Windows**: venv → LocalStack SQS → API → run scrapers.

```text
auctra-api  ←  listener (SQS → batches)
     ↑
LocalStack  ←  daemon (listing pages → enqueue)
     ↑
python run.py scrapers
```

### Prerequisites (one time)

| Tool | Why |
| --- | --- |
| Python 3.10+ | Scraper runtime |
| Docker Desktop | LocalStack runs in Docker |
| AWS CLI v2 | Create local SQS queues |
| LocalStack Desktop | Optional — UI to browse queue messages (Path A) |

### Step 1 — Clone, venv, install

**1. Clone the repo**

```bash
git clone https://gitlab.com/auctra/auctra-scrapers.git
cd auctra-scrapers
```

**2. Create a virtual environment**

Mac / Linux:

```bash
python3 -m venv .venv
```

Windows (PowerShell):

```powershell
py -m venv .venv
```

**3. Activate the virtual environment**

Mac / Linux:

```bash
source .venv/bin/activate
```

Windows (PowerShell):

```powershell
.\.venv\Scripts\Activate.ps1
```

**4. Install dependencies**

```bash
pip install -r requirements-dev.txt
```

Production hosts install only `requirements.txt` (no test tools).

**5. Copy the local env template**

Mac / Linux:

```bash
cp .env.local.example .env
```

Windows (PowerShell):

```powershell
Copy-Item .env.local.example .env
```

### Step 2 — Configure `.env`

Minimum for local HTTP + SQS:

```env
INGESTION_SINK=http
AUCTRA_API_BASE_URL=http://localhost:3000
BAANK_NET_SCRAPER_CREDENTIAL=ak_<your-key>
SCRAPER_VERSION=local-dev
INGESTION_RUN_MODE=DEVELOPMENT

AWS_ENDPOINT_URL=http://localhost:4566
AWS_ACCESS_KEY_ID=test
AWS_SECRET_ACCESS_KEY=test
AWS_REGION=ap-south-1

# Optional: Disable schema validation for local JSON development (only valid when INGESTION_SINK=local-json)
# INGESTION_SKIP_SCHEMA_VALIDATION=true
```

BaankNet filters (`city_id`, `max_pages`, etc.) and the SQS queue name (`auctra-baanknet-properties`) live in [`scrapers/sources/baank_net/config.py`](scrapers/sources/baank_net/config.py), not in `.env`.

### Step 3 — Start LocalStack (pick one path)

Both paths use port **4566**. Do **not** run Desktop and Docker Compose at the same time.

#### Path A — LocalStack Desktop (recommended, has UI)

Docker Desktop must be **running**. LocalStack Desktop starts the container from its UI — you do **not** press Play on the image in Docker Desktop, and you do **not** use `docker compose` on this path.

You **do** need the LocalStack Docker image on your machine. If it was never pulled, or you deleted it, pull it before launching (see step 2).

**1. Start Docker Desktop**

Wait until the bottom status says **Engine running**.

**2. Make sure the LocalStack image exists**

If Docker Desktop → **Images** already shows `localstack/localstack:latest`, skip this step.

If the image is missing (or LocalStack Desktop shows `No such image: localstack/localstack:latest`), pull it:

```powershell
docker pull localstack/localstack:latest
```

Mac / Linux:

```bash
docker pull localstack/localstack:latest
```

**3. Launch LocalStack from LocalStack Desktop**

Open the **LocalStack Desktop** app (separate from Docker Desktop).

If you see **+ Launch New LocalStack Container**, click it.

Wait until the instance is running and the endpoint is `http://localhost:4566`.

If LocalStack Desktop cannot find an existing container, use **Can't see your container? Add custom endpoint** only when you already started LocalStack another way (for example Path B). For a fresh Path A setup, use **Launch New LocalStack Container**.

**4. Create the SQS queues** (once per LocalStack reset)

Desktop starts the container, but it does **not** create our queues. After the container is up, create them once with the AWS CLI (queues will later come from CDK — this is local-only for now):

```bash
export AWS_ENDPOINT_URL=http://localhost:4566
export AWS_REGION=ap-south-1
export AWS_ACCESS_KEY_ID=test
export AWS_SECRET_ACCESS_KEY=test
export QUEUE=auctra-baanknet-properties

aws sqs create-queue --queue-name "${QUEUE}-dlq" --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION"

DLQ_URL=$(aws sqs get-queue-url --queue-name "${QUEUE}-dlq" --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION" --output text)
DLQ_ARN=$(aws sqs get-queue-attributes --queue-url "$DLQ_URL" --attribute-names QueueArn --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION" --query 'Attributes.QueueArn' --output text)

aws sqs create-queue \
  --queue-name "$QUEUE" \
  --attributes "VisibilityTimeout=120,RedrivePolicy={\"deadLetterTargetArn\":\"$DLQ_ARN\",\"maxReceiveCount\":\"5\"}" \
  --endpoint-url "$AWS_ENDPOINT_URL" \
  --region "$AWS_REGION"
```

Windows (PowerShell) — same idea; if `--attributes` JSON gets mangled, use Git Bash / WSL with the block above:

```powershell



# Do not use $input (reserved in PowerShell). Write UTF-8 without BOM.
$json = @"
{
  "QueueName": "$QUEUE",
  "Attributes": {
    "VisibilityTimeout": "120",
    "RedrivePolicy": "{\"deadLetterTargetArn\":\"$DLQ_ARN\",\"maxReceiveCount\":\"5\"}"
  }
}
"@
$path = Join-Path $env:TEMP "auctra-sqs-create.json"
[System.IO.File]::WriteAllText($path, $json)
aws sqs create-queue --cli-input-json "file://$($path -replace '\\','/')" --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION
```

**5. Confirm the queues exist**

In LocalStack Desktop → **Resources** → **SQS**, you should see:

- `auctra-baanknet-properties`
- `auctra-baanknet-properties-dlq`

For C1, repeat the queue steps with `QUEUE=auctra-c1-bankeauction-properties` (or run
`auctra-api/scripts/setup-localstack.sh`, which creates both sources' queues).

**6. Stop LocalStack later** (when finished)

Stop LocalStack from the Desktop app. Do not also run Path B.

#### Path B — Docker Compose (no Desktop UI)

**1. Start Docker Desktop**

Wait until Docker is fully running.

**2. Start LocalStack with Compose**

From the repo root:

```bash
docker compose -f docker-compose.localstack.yml up -d
```

**3. Check that it is running**

```bash
docker compose -f docker-compose.localstack.yml ps
```

**4. Create the SQS queues** with the same AWS CLI commands as Path A step 4 (once per LocalStack reset). Compose only starts LocalStack; it does not create queues.

**5. Stop LocalStack later** (when finished)

```bash
docker compose -f docker-compose.localstack.yml down
```

Production AWS: see [`.env.production.example`](.env.production.example) — leave `AWS_ENDPOINT_URL` unset.

### Step 4 — Start the API

**1. Start auctra-api** in its own repo / terminal (default URL: `http://localhost:3000`).

The scraper does not start the API for you.

**2. Confirm the scraper is allowed to crawl**

`GET /api/v1/ingestion/me` must return:

- `status`: **`ACTIVE`**
- `nextRunAt`: **set and due** (`now >= nextRunAt`)

If `nextRunAt` is **`null`**, the daemon will **not** crawl — it waits.

Details: [docs/BAANKNET_RUNTIME_POLICY.md](docs/BAANKNET_RUNTIME_POLICY.md).

### Step 5 — Run scrapers

**1. Make sure your venv is still active**

Mac / Linux:

```bash
source .venv/bin/activate
```

Windows (PowerShell):

```powershell
.\.venv\Scripts\Activate.ps1
```

**2. Enable the sources you want**

[`config/scrapers.yaml`](config/scrapers.yaml). Both flags on means one supervisor starts four processes (listener + daemon for each source). They crawl at the same time, on separate queues.

```yaml
scrapers:
  baanknet: true
  c1bankeauction: true
```

**3. Make both schedules due**

A daemon crawls only when its own scraper is `ACTIVE` and `nextRunAt` is in the past. `nextRunAt: null` does not start a run. After a close, the API moves `nextRunAt` forward, including when the run is partial (`isComplete: false`).

Local database (user, password, and database from `auctra-api/.env.example`):

```bash
psql "postgresql://auctra:auctra@localhost:5433/auctra" -c \
"UPDATE scrapers SET next_run_at = now() - interval '1 minute'
 WHERE code IN ('BANKNET_CRAWLER', 'C1_BANKEAUCTION');"
```

The same change is `PATCH /api/v1/scrapers/:id` with the current `version` and a past `nextRunAt`. The first poll can take up to `DAEMON_POLLING_INTERVAL_SECONDS` (default 300).

**4. Keep a test short**

Leave the caps unset for a full crawl (60 seconds between listing pages). For a check, set a cap and restart the supervisor. A running process keeps the values it loaded at start.

| Source | Cap | Where |
| --- | --- | --- |
| BaankNet | `max_pages = 1` | `scrapers/sources/baank_net/config.py` |
| Bankeauction | `max_listings = 3` | `scrapers/sources/c1_bankeauction/config.py` |

One-shot equivalent for Bankeauction: `python run.py c1bankeauction run --limit 3`. Do not start that while the supervisor listener for the same source is already running.

**5. (Optional) Dry-run first**

Mac / Linux:

```bash
python run.py scrapers --dry-run
```

Windows:

```powershell
py run.py scrapers --dry-run
```

**6. Start the supervisor** (one copy only; listener + daemon per enabled source)

Mac / Linux:

```bash
python run.py scrapers
```

Windows:

```powershell
py run.py scrapers
```

### Step 6 — Verify

**1. Check the scraper logs**

With both sources enabled you should see four processes, then fetches from both sites in the same minute:

```text
INFO | scrapers.supervisor | Supervisor started (baanknet.listener, baanknet.daemon, c1bankeauction.listener, c1bankeauction.daemon)
INFO | baank_net | Discovering BaankNet page 1 (page_size=25, end_page=None, max_pages=None)
INFO | baank_net | Fetching: GET https://baanknet.com/...
INFO | c1_bankeauction | Fetching: POST https://www.bankeauctions.com/...
```

`max_pages=1` or `stopped at the N-listing cap` means this process is still on a short cap. Change the config and restart. `Waiting: before scheduled run time` means that source's `nextRunAt` is still in the future.

**2. Check what the API kept**

```bash
psql "postgresql://auctra:auctra@localhost:5433/auctra" -c \
"SELECT s.code, r.status, r.is_complete, r.received_count,
        r.started_at AT TIME ZONE 'Asia/Kolkata' AS started_ist
 FROM crawl_runs r JOIN scrapers s ON s.id = r.scraper_id
 ORDER BY r.started_at DESC LIMIT 6;"
```

`RECEIVING` is in progress. `COMPLETED` with `is_complete` false is a capped or `DEVELOPMENT` run; the schedule still moves forward. A new auction is a `DRAFT` candidate. The same auction sent again is `HIDDEN_DUPLICATE` and the visible list does not grow.

**3. View SQS messages**

Path A (Desktop UI): LocalStack Desktop → **SQS** → `auctra-baanknet-properties` and `auctra-c1-bankeauction-properties` (refresh after the daemon enqueues).

Path A or B (CLI), once per queue name:

```bash
aws sqs get-queue-attributes \
  --queue-url "$(aws sqs get-queue-url --queue-name auctra-baanknet-properties --endpoint-url http://localhost:4566 --region ap-south-1 --output text)" \
  --attribute-names ApproximateNumberOfMessages,ApproximateNumberOfMessagesNotVisible \
  --endpoint-url http://localhost:4566 \
  --region ap-south-1
```

Daemon **enqueues** when a scheduled crawl runs; the listener **deletes** messages after the API accepts the batch holding them. An empty queue often means the listener is keeping up.

### Troubleshooting

| Symptom | Fix |
| --- | --- |
| `SQS queue does not exist` | Re-run Step 3 queue creation |
| Connection refused `:4566` | Start LocalStack (Path A or B) |
| Port 4566 in use | Stop the other LocalStack path |
| `Waiting: before scheduled run time` | Set that scraper's `nextRunAt` to now or the past (Step 5.3) |
| `nextRunAt is null` | Set a timestamp. Null does not start a crawl |
| Crawl stops after 1 page or 3 listings | The running process still has `max_pages` or `max_listings`. Clear the cap and restart |
| Same auctions, no new rows | Those record keys are already stored as `HIDDEN_DUPLICATE`. A later listing that is new shows up as `DRAFT` |
| No messages in queue | Check schedule + daemon logs |
| `No such image: localstack/localstack:latest` | Run `docker pull localstack/localstack:latest`, then launch again from LocalStack Desktop |
| Compose license error | Use Path A (Desktop) |

## Commands

All commands run from the **repo root** (venv active). Replace `python` with `py` on Windows if needed.

| Command | Use when |
| --- | --- |
| `python run.py scrapers` | **Normal** — supervisor starts listener + daemon per enabled source |
| `python run.py scrapers --dry-run` | See which processes would start |
| `python run.py <source> daemon` | Debug daemon only (discover → enqueue) |
| `python run.py <source> listener` | Debug listener only (SQS → batches); `worker` is an alias |
| `python run.py baanknet run` | **Local one-shot** — enumerate + drain in one process (tests / JSON sink) |
| `python run.py baanknet run --resume <id>` | Resume a one-shot run |
| `python run.py baanknet --once` | Alias for `run` |
| `python run.py c1bankeauction run --limit 10` | C1 one-shot with a development cap ([C1 runbook](docs/C1_OPERATIONS_RUNBOOK.md)) |

`<source>` is `baanknet` or `c1bankeauction`. Enable sources in `config/scrapers.yaml`.

Production is always **listener + daemon** per source via `python run.py scrapers`. Do not cron scrape times — the API schedule (`nextRunAt`) drives when to crawl. Deploy with **systemd** (`Restart=always`).

One-shot exit codes and examples: [docs/BAANKNET_RUN_COMMAND.md](docs/BAANKNET_RUN_COMMAND.md).

## Tests

```bash
pytest                                                    # full suite
pytest tests/ingestion/v1 -q                              # contract v1 (needs ../auctra-api/contracts or AUCTRA_API_CONTRACTS)
pytest tests/scrapers/sources/baank_net/test_recovery_integration.py -q
AUCTRA_API_BASE_URL=http://localhost:3000 pytest -m integration   # live API (opt-in)
```

Contract pin: [`contracts/ingestion/v1/manifest.pin.json`](contracts/ingestion/v1/manifest.pin.json). Rules: [docs/INGESTION_CONTRACT_V1.md](docs/INGESTION_CONTRACT_V1.md).

Operations runbook (monitoring, recovery, E2E): [docs/BAANKNET_OPERATIONS_RUNBOOK.md](docs/BAANKNET_OPERATIONS_RUNBOOK.md).

## BaankNet configuration

All scrape scope and pacing in [`scrapers/sources/baank_net/config.py`](scrapers/sources/baank_net/config.py). Credential in `.env` (`BAANK_NET_SCRAPER_CREDENTIAL`).

| Field | Default | Meaning |
| --- | --- | --- |
| `city_id` / `bank_id` | `None` | Filters. `None` crawls every city and bank |
| `start_page` | `1` | First listing page (1-based) |
| `page_size` | `25` | Listings per page |
| `end_page` | `None` | Stop after this page (inclusive) |
| `max_pages` | `None` | Max pages from `start_page` — set `end_page` **or** `max_pages`, not both |
| `listing_request_delay_seconds` | `60.0` | Pause between listing pages (+ jitter) |
| `detail_request_delay_seconds` | `12.0` | Pause between detail requests (+ jitter) |
| `batch_size` | `None` | Override `INGESTION_BATCH_SIZE` for this source |
| `output_dir` | `output/baank_net` | All BaankNet artifacts |

**Pagination examples**

| Goal | Config |
| --- | --- |
| Pages 1–10 | `start_page=1`, `end_page=10` |
| Dev: one page | `start_page=1`, `max_pages=1`, `page_size=5` |
| Full production crawl | leave `end_page` and `max_pages` unset |

Bankeauction pacing and its cap live in [`scrapers/sources/c1_bankeauction/config.py`](scrapers/sources/c1_bankeauction/config.py). `max_listings` defaults to `None` (walk every live auction). Set it only for a short test, then restart the supervisor.

**Output layout** under `output/baank_net/`: `checkpoints/` (plus `.processed.json`), `batches/` (local sink). Listing bodies travel on SQS; discovery progress is checkpoint + in-memory counts only.

## Production architecture

**Topology (per source):** the daemon walks listing pages and enqueues to the source's SQS queue; the listener polls that queue, fetches details, uploads assets, submits batches and calls `complete_run`. `python run.py <source> run` is a dev helper that does both in one process.

**Runtime policy** (from API `GET /me`):

| Field | Role |
| --- | --- |
| `status` | Must be `ACTIVE` to crawl; `DISABLED` → daemon waits |
| `nextRunAt` | Earliest start time; `null` = no run scheduled |
| `scheduleIntervalSeconds` | API advances `nextRunAt` on every close: full interval after a successful close (including `isComplete: false`), `min(interval, 1 h)` after a failed one |

**Schedule loop:** [`scrapers/base/schedule.py`](scrapers/base/schedule.py) (`run_schedule_loop`, `is_due`: no config, inactive, not scheduled, not yet, due). While waiting, the daemon polls every `daemon_polling_interval_seconds` (default 300s); an error in a poll or crawl is logged and retried at the next tick. BaankNet re-checks status after each page.

Run **one listener** per queue. A child that crashes is restarted with backoff (1 s → 60 s); more than 5 crashes in 30 minutes, or exit code 2 (config failure), stops **that source only**. The supervisor exits when no source is left or on a signal.

## Reference

### Bounded batches

Production batches flush from the **listener**. Size: `min(configured, 100)` (v1 contract cap). Partial batches flush after `INGESTION_BATCH_MAX_WAIT_SECONDS` and before checkpoint advance.

| Variable | Default | Meaning |
| --- | --- | --- |
| `INGESTION_BATCH_SIZE` | `10` | Records per batch |
| `INGESTION_BATCH_MAX_WAIT_SECONDS` | `10` | Max wait before flushing partial batch |
| `INGESTION_BATCH_OUTPUT_DIR` | `output/batches` | Local sink root |

Local layout: `output/baank_net/batches/{clientRunId}/batch-NNNN.json`.

### Checkpoints and resume

BaankNet: the daemon checkpoints after each enqueued page; the listener tracks accepted property IDs. Files: `output/baank_net/checkpoints/{clientRunId}.json`. C1: `output/c1_bankeauction/checkpoints/` (daemon) and `output/c1_bankeauction/listener/` (listener).

Admin tool (dry-run by default):

```bash
python -m tools.checkpoints list --source baanknet
python -m tools.checkpoints purge --source baanknet --status completed --older-than 30d --apply
python -m tools.checkpoints reconcile --run-id <clientRunId> --source baanknet   # after a failed hand-off; add --apply
```

After `pip install -e .`, use `checkpointctl` instead.

### Ingestion API (`INGESTION_SINK=http`)

Flow: `POST /runs` → batch submits with `Idempotency-Key: {clientRunId}:{sequence}` → `complete_run` or `fail_run`. Required: `AUCTRA_API_BASE_URL` and the source's credential (`BAANK_NET_SCRAPER_CREDENTIAL`, `C1_BANKEAUCTION_SCRAPER_CREDENTIAL`).

### Recoverable handoff

BaankNet's `PageHandoffCoordinator` (`scrapers/sources/baank_net/handoff/`) retries batch submit with the same idempotency key. Checkpoint advances only after all batches for a page are accepted. Config: `INGESTION_HANDOFF_MAX_ATTEMPTS` (default 5), backoff via `INGESTION_HANDOFF_BASE_DELAY_SECONDS` / `MAX_DELAY_SECONDS`.

### SQS work queue

Each source owns its queue name in source config. BaankNet default: `auctra-baanknet-properties` in `BaankNetConfig` (override `BAANK_NET_SQS_QUEUE_NAME`). C1 default: `auctra-c1-bankeauction-properties` in `C1Config` (override `C1_BANKEAUCTION_SQS_QUEUE_NAME`). Do not put a global `SQS_QUEUE_NAME` in `.env`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `AWS_REGION` | required | AWS region |
| `AWS_ENDPOINT_URL` | unset | `http://localhost:4566` for LocalStack |
| `SQS_VISIBILITY_TIMEOUT_SECONDS` | `120` | Message visibility |
| `SQS_HEARTBEAT_INTERVAL_SECONDS` | `30` | Visibility extension interval |
| `SQS_CIRCUIT_BREAKER_THRESHOLD` | `5` | Transient failures before the listener pauses |
| `SQS_MAX_MESSAGES_PER_RECEIVE` | `10` | Messages per receive (BaankNet) |

The queue black box is [`scrapers/workqueue/`](scrapers/workqueue/): `SqsQueue` (the only SQS client) and `run_consumer` (receive, heartbeat, `Done`/`Retry`/`DeadLetter`/`Hold`). BaankNet wraps it in `scrapers/sources/baank_net/work_queue/`. Local setup: [Step 3](#step-3--start-localstack-pick-one-path) above.

Unit tests use the fakes in `tests/support/`.

## Architecture

`BaseScraper` ([`scrapers/base/base_scraper.py`](scrapers/base/base_scraper.py)) provides `fetch(..., pace="listing"|"detail")` with pacing, retries and logging. Each source in `scrapers/sources/` subclasses it and owns its daemon, listener, checkpoint and messages, built on the shared black boxes. See [docs/ADDING_A_SOURCE.md](docs/ADDING_A_SOURCE.md).
