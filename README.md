# Auctra Scrapers

Collection of scrapers for extracting auction data, pre-processing, and dispatching to the API.

## Project structure

```
auctra-scrapers/
├── config/                 # App settings (.env) + supervisor toggles (scrapers.yaml)
├── models/                 # Shared data shapes (AuctionSubmission, …)
├── scrapers/
│   ├── base/               # BaseScraper, daemon loop, runtime policy
│   ├── crawl/              # Crawl/checkpoint infrastructure
│   ├── handoff/            # Batch retries and checkpoint gating
│   ├── sinks/              # Local JSON vs HTTP ingestion
│   ├── supervisor/         # Starts daemon + worker per enabled source
│   ├── workqueue/          # Queue transport, lease, visibility heartbeat
│   ├── workers/            # Queue message processing (generic)
│   └── sources/baank_net/  # Source-specific discovery, mapping, run
├── services/auctra_api/    # Ingestion API client
├── ingestion/              # Wire serializer (v1) + S3 asset uploads
├── tests/                  # pytest (mirrors package layout)
└── docs/                   # Contracts and runbooks
```

### Glossary

| Term | Role |
| --- | --- |
| **Daemon** | Discovers source listings and enqueues work. |
| **Work queue** | Transports work messages (SQS / in-memory). |
| **Worker** | Consumes queue messages and processes properties. |
| **Source** | Understands one external site (e.g. BaankNet). |
| **Ingestion** | Builds the Auctra API payload (v1 contract). |
| **Handoff** | Reliably submits accepted batches to the backend. |

### Policies (do not merge)

| Module | Owns |
| --- | --- |
| `scrapers/handoff/policy.py` | Batch handoff / API acceptance retry |
| `scrapers/workers/failure_policy.py` | Per-message queue failure (retry / DLQ / abort) |
| `scrapers/sources/baank_net/checkpoint_policy.py` | BaankNet checkpoint resume rules |
| `scrapers/sources/baank_net/run/policy.py` | BaankNet run-start behavior |

Key paths: [`config/settings.py`](config/settings.py) (`.env`), [`config/scrapers.yaml`](config/scrapers.yaml) (enable sources), [`scrapers/sources/baank_net/config.py`](scrapers/sources/baank_net/config.py) (filters, pacing, pagination). Full index: [docs/README.md](docs/README.md).

## Local development (step-by-step)

End-to-end for **Mac/Linux** and **Windows**: venv → LocalStack SQS → API → run scrapers.

```text
auctra-api  ←  worker (SQS → batches)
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
pip install -r requirements.txt
```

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

# Optional: Disable schema validation for local development without auctra-api contracts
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
$env:AWS_ENDPOINT_URL = "http://localhost:4566"
$env:AWS_REGION = "ap-south-1"
$env:AWS_ACCESS_KEY_ID = "test"
$env:AWS_SECRET_ACCESS_KEY = "test"
$QUEUE = "auctra-baanknet-properties"

aws sqs create-queue --queue-name "$QUEUE-dlq" --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION

$DLQ_URL = aws sqs get-queue-url --queue-name "$QUEUE-dlq" --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION --output text
$DLQ_ARN = aws sqs get-queue-attributes --queue-url $DLQ_URL --attribute-names QueueArn --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION --query "Attributes.QueueArn" --output text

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

**2. (Optional) Check which sources are enabled**

Edit [`config/scrapers.yaml`](config/scrapers.yaml) if needed (`baanknet: true`).

**3. (Optional) Dry-run first**

Mac / Linux:

```bash
python run.py scrapers --dry-run
```

Windows:

```powershell
py run.py scrapers --dry-run
```

**4. Start the supervisor** (daemon + worker)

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

You should see lines like:

```text
INFO | scrapers.supervisor | Supervisor started (baanknet.worker, baanknet.daemon)
INFO | baank_net.worker    | Property worker loop started
INFO | baank_net.daemon    | Daemon starting ...
```

**2. View SQS messages**

Path A (Desktop UI): LocalStack Desktop → **SQS** → `auctra-baanknet-properties` (refresh after the daemon enqueues).

Path A or B (CLI):

```bash
aws sqs get-queue-attributes \
  --queue-url "$(aws sqs get-queue-url --queue-name auctra-baanknet-properties --endpoint-url http://localhost:4566 --region ap-south-1 --output text)" \
  --attribute-names ApproximateNumberOfMessages,ApproximateNumberOfMessagesNotVisible \
  --endpoint-url http://localhost:4566 \
  --region ap-south-1
```

Daemon **enqueues** when a scheduled crawl runs; worker **deletes** messages after the API accepts a batch. An empty queue often means the worker is keeping up.

### Troubleshooting

| Symptom | Fix |
| --- | --- |
| `SQS queue does not exist` | Re-run Step 3 queue creation |
| Connection refused `:4566` | Start LocalStack (Path A or B) |
| Port 4566 in use | Stop the other LocalStack path |
| `Waiting: before scheduled run time` | Set API `nextRunAt` to now or past |
| `nextRunAt is null` | API must set a schedule |
| No messages in queue | Check schedule + daemon logs |
| `No such image: localstack/localstack:latest` | Run `docker pull localstack/localstack:latest`, then launch again from LocalStack Desktop |
| Compose license error | Use Path A (Desktop) |

## Commands

All commands run from the **repo root** (venv active). Replace `python` with `py` on Windows if needed.

| Command | Use when |
| --- | --- |
| `python run.py scrapers` | **Normal** — supervisor starts daemon + worker per enabled source |
| `python run.py scrapers --dry-run` | See which processes would start |
| `python run.py baanknet daemon` | Debug daemon only (discover → enqueue) |
| `python run.py baanknet worker` | Debug worker only (SQS → batches) |
| `python run.py baanknet run` | **Local one-shot** — enumerate + drain in one process (tests / JSON sink) |
| `python run.py baanknet run --resume <id>` | Resume a one-shot run |
| `python run.py baanknet --once` | Alias for `run` |

Production is always **daemon + worker** via `python run.py scrapers`. Do not cron scrape times — the API schedule (`nextRunAt`) drives when to crawl. Deploy with **systemd** (`Restart=always`).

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
| `city_id` / `bank_id` | `3974` / `11` | Filters (`None` = no filter) |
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

**Output layout** under `output/baank_net/`: `checkpoints/` (plus `.processed.json`), `batches/` (local sink). Listing bodies travel on SQS; discovery progress is checkpoint + in-memory counts only.

## Production architecture

**Topology:** daemon walks listing pages and enqueues to SQS; worker polls SQS, fetches details, uploads assets, submits batches, calls `complete_run`. `python run.py baanknet run` is a dev helper that does both in one process.

**Runtime policy** (from API `GET /me`):

| Field | Role |
| --- | --- |
| `status` | Must be `ACTIVE` to crawl; `DISABLED` → daemon waits |
| `nextRunAt` | Earliest start time; `null` = no run scheduled |
| `scheduleIntervalSeconds` | API advances schedule after a complete crawl |

**Daemon states:** `WAIT_INACTIVE`, `WAIT_SCHEDULE`, `RUN_CRAWL`, `WAIT_CONFIG_ERROR`, `SHUTDOWN` — see [`scrapers/base/daemon.py`](scrapers/base/daemon.py). While waiting, daemon polls every `daemon_polling_interval_seconds` (default 300s). During a crawl, status is re-checked after each page.

Run **one worker** per queue. If any supervised child exits, the supervisor stops the rest and exits non-zero.

## Reference

### Bounded batches

Production batches flush from the **worker**. Size: `min(configured, 100)` (v1 contract cap). Partial batches flush after `INGESTION_BATCH_MAX_WAIT_SECONDS` and before checkpoint advance.

| Variable | Default | Meaning |
| --- | --- | --- |
| `INGESTION_BATCH_SIZE` | `10` | Records per batch |
| `INGESTION_BATCH_MAX_WAIT_SECONDS` | `10` | Max wait before flushing partial batch |
| `INGESTION_BATCH_OUTPUT_DIR` | `output/batches` | Local sink root |

Local layout: `output/baank_net/batches/{clientRunId}/batch-NNNN.json`.

### Checkpoints and resume

Daemon checkpoints after each enqueued page; worker tracks accepted property IDs. Files: `output/baank_net/checkpoints/{clientRunId}.json`.

Admin tool (dry-run by default):

```bash
python -m tools.checkpoints list --source baanknet
python -m tools.checkpoints purge --source baanknet --status completed --older-than 30d --apply
```

After `pip install -e .`, use `checkpointctl` instead.

### Ingestion API (`INGESTION_SINK=http`)

Flow: `POST /runs` → batch submits with `Idempotency-Key: {clientRunId}:{sequence}` → `complete_run` or `fail_run`. Required: `AUCTRA_API_BASE_URL`, `BAANK_NET_SCRAPER_CREDENTIAL`.

### Recoverable handoff

`PageHandoffCoordinator` retries batch submit with the same idempotency key. Checkpoint advances only after all batches for a page are accepted. Config: `INGESTION_HANDOFF_MAX_ATTEMPTS` (default 5), backoff via `INGESTION_HANDOFF_BASE_DELAY_SECONDS` / `MAX_DELAY_SECONDS`.

### SQS work queue

Each source owns its queue name in source config. BaankNet default: `auctra-baanknet-properties` in `BaankNetConfig`. Optional env override: `BAANK_NET_SQS_QUEUE_NAME` (CDK / staging). Do not put a global `SQS_QUEUE_NAME` in `.env`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `AWS_REGION` | required | AWS region |
| `AWS_ENDPOINT_URL` | unset | `http://localhost:4566` for LocalStack |
| `SQS_VISIBILITY_TIMEOUT_SECONDS` | `120` | Message visibility |
| `SQS_HEARTBEAT_INTERVAL_SECONDS` | `30` | Visibility extension interval |
| `SQS_CIRCUIT_BREAKER_THRESHOLD` | `5` | Transient failures before abort |

Scraper code uses [`PropertyWorkQueue`](scrapers/workqueue/base.py); SQS implementation in [`scrapers/workqueue/sqs.py`](scrapers/workqueue/sqs.py). Local setup: [Step 3](#step-3--start-localstack-pick-one-path) above.

Unit tests use an in-memory queue automatically.

## Architecture

`BaseScraper` ([`scrapers/base/base_scraper.py`](scrapers/base/base_scraper.py)) provides HTTP, auth, rate limiting, logging, and validation. Each source in `scrapers/sources/` implements parsing and mapping only.
