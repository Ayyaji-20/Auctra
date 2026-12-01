# Adding a scraping source

How to add a new site (the "source") next to BaankNet and C1. C1 Bankeauctions
(`scrapers/sources/c1_bankeauction/`) is the worked example throughout.

## 1. How the repo is split

| Kind | Where | Rule |
|---|---|---|
| **Shared black boxes** | `utils/`, `services/auctra_api/`, `ingestion/`, `scrapers/base/`, `scrapers/workqueue/`, `scrapers/sinks/`, `scrapers/supervisor/` | Do one generic job behind a small public interface. Hold no run state, make no decisions, **never import a source** |
| **A source** | `scrapers/sources/<name>/` | Owns everything about its site **and** its run flow: daemon, listener, checkpoint, queue message format, failure and completion rules. **Never imports another source** |

`tests/scrapers/test_architecture_boundaries.py` enforces both import rules for every folder under
`scrapers/sources/` automatically.

Each source runs as two independent processes on its **own** SQS queue (+ DLQ):

```
config/scrapers.yaml ── supervisor ──┬── run.py <source> daemon   ─► <source> queue ─► run.py <source> listener
                                     └── (one pair per enabled source; a crashing source stops only itself)
```

## 2. The black boxes you use

| Box | Use | Never does |
|---|---|---|
| `scrapers/base/base_scraper.BaseScraper` | `fetch(path, method=, pace="listing"\|"detail", params=, body=, form_data=)`: pacing, retries, logging; errors raise `FetchError` with `status_code` | run, queue or checkpoint anything |
| `utils/http_client`, `utils/binary_http` | JSON/text requests, file download/upload; one retry loop (timeouts, dropped connections, retryable statuses) | decide what a 404 means |
| `services/auctra_api` | `IngestionService` (`start_run`, `get_run`, `submit_batch`, `complete_run`, `fail_run`), `HttpRuntimeConfigClient.for_credential(...)` | retry beyond one request |
| `ingestion/assets.RecordAssetUploader` | upload one record's files (presign → PUT → complete), `store_document_bytes` for files you already have | decide which files exist |
| `ingestion/v1` | `serialize_record`, contract validation, `BatchBuffer`, hashes | any I/O |
| `utils/json_store.JsonFileStore` | atomic JSON files with a lock (checkpoints, outcome files) | know what's inside |
| `utils/shutdown.ShutdownFlag` | `install()`, `.requested`, `.sleep(s)`: SIGINT/SIGTERM set a flag, no `KeyboardInterrupt` | stop code mid-line |
| `scrapers/base/schedule` | `run_schedule_loop(poll, on_due, on_tick, interval_seconds, shutdown, logger)`, `is_due(runtime, now)` | decide how to crawl |
| `scrapers/workqueue` | `SqsQueue.from_config(SqsConfig(...))`, `send_many(bodies)`; `run_consumer(queue, handler, settings, shutdown, logger)` | parse messages, batch, count retries, know runs |
| `scrapers/base/exit_codes` | `SUCCESS 0`, `RUNTIME_FAILURE 1`, `CONFIG_FAILURE 2`, `PARTIAL 3` | |

### The listener contract

`run_consumer` receives from your queue, keeps every unsettled message hidden (heartbeat), and calls
your handler. Your handler returns one outcome; the box carries it out:

| Outcome | Box does |
|---|---|
| `Done()` | deletes the message |
| `Retry(delay_seconds, pause_seconds=0)` | message visible again after `delay`; optionally stops receiving for `pause` (outages) |
| `DeadLetter(reason, error_code, detail)` | sends a DLQ envelope, then deletes (never deletes if the DLQ send fails) |
| `Hold()` | keeps it hidden until you call `message.settle(Done()/Retry(...))` later (e.g. after a batch is accepted) |
| exception | releases the message after `error_release_delay_seconds` |

Handlers also get `on_idle()`, `on_stop(reason)` and `on_lost(messages)`. Delivery is
at-least-once with no ordering, so handlers must be safe to repeat (C1 keeps an outcome file).

## 3. Before writing code: understand the site

| Question | Why |
|---|---|
| How are auctions listed (pages, offsets, filters, row limits)? | Shapes discovery and its resume cursor. C1 caps at 1,000 rows, so it walks state → price split → offset |
| Does each auction have a **stable ID**? | It becomes the record key `<PREFIX>:<id>`. It must never change for the same auction |
| Does the list report a total? | Lets discovery detect a short crawl (`isComplete=false`) |
| Where are the details and files? | Listener: detail fetch, mapping, documents |
| Date timezone, price and area formats? | Mapping: dates to UTC; area keeps its unit |
| Allowed request rate? | Pacing (C1: 60 s per list page, 10 s per detail page) |

## 4. Files to write

```
scrapers/sources/<name>/
  constants.py   SOURCE_NAME, record key prefix
  config.py      pacing, output_dir, sqs_queue_name (+ env override)
  scraper.py     <Name>Scraper(BaseScraper): site requests via self.fetch(pace=...)
  mapping.py     site data → models.auction.AuctionSubmission (or a skip reason)
  messages.py    its queue message format (include source + schemaVersion), encode/decode
  checkpoint.py  what the daemon saves to resume (via JsonFileStore)
  daemon.py      main(): preflight → ShutdownFlag → run_schedule_loop(on_due=crawl, on_tick=maintenance)
  listener.py    handler for run_consumer + per-run outcome file + run completion
  cli.py         subcommands run | daemon | listener (worker alias)
  run.py         optional one-shot in one process (local JSON sink by default)
```

C1 equivalents: `scraper.py`, `mapping.py`, `messages.py` (`ListingMessage`, `DiscoveryFinished`),
`checkpoint.py` (`C1Checkpoint` with cursor + ledger of event numbers), `daemon.py` (`C1Daemon`),
`listener.py` (`C1Handler`, `OutcomeStore`), `cli.py`, `run.py`.

Shape of a source's entry points (from C1):

```python
# daemon.py
def main() -> int:
    settings, config = Settings(), load_c1_config(Settings())
    credential = preflight(settings)                 # exit CONFIG_FAILURE (2) if missing
    shutdown = ShutdownFlag().install()
    daemon = C1Daemon(settings, config, site=..., api=..., queue=build_queue(...), store=...)
    run_schedule_loop(poll=runtime.fetch, on_due=daemon.on_due, on_tick=daemon.on_tick,
                      interval_seconds=settings.daemon_polling_interval_seconds,
                      shutdown=shutdown, logger=logger)
    return SUCCESS

# listener.py
def main() -> int:
    ...
    reason = run_consumer(queue, C1Handler(...), settings=ConsumerSettings(...),
                          shutdown=shutdown, logger=logger)
    return SUCCESS if reason in (StopReason.SHUTDOWN, StopReason.IDLE) else RUNTIME_FAILURE
```

Rules that keep runs correct (copy them, they're per source on purpose):

- The daemon **resumes the open run**; the API keeps `nextRunAt` in the past while a run is open.
- Record each listing in the checkpoint **before** sending it; re-send unsent entries on resume.
- Report `isComplete=true` only when discovery saw everything (no cap, no problems, no gap). The API
  rejects `isComplete=true` for DEVELOPMENT runs and checks
  `discoveredCount == submittedRecordCount + locallyRejectedCount`.
- The listener dedupes by item ID before submitting, so a redelivered message isn't counted twice.

## 5. Register the source in the repo

| Where | Line |
|---|---|
| `scrapers/registry.py` | `"<name without _>": "scrapers.sources.<name>.cli"` |
| `config/scrapers.yaml` | `<name without _>: false` (turn on when ready) |
| `.env` | `<NAME>_SCRAPER_CREDENTIAL=<keyId>.<secret>`; optional `<NAME>_SQS_QUEUE_NAME` |

## 6. Tests

- Save real responses as fixtures under `tests/fixtures/<name>/`.
- Mapping tests from fixtures; daemon and listener tests with the fake queue in `tests/support/`
  and a fake API (see `tests/scrapers/sources/c1_bankeauction/fakes.py`).
- The boundary test runs for your folder automatically.

```bash
.venv/bin/python -m pytest -q tests/scrapers/sources/<name>
```

## 7. Queue, API registration, local run

**Queue + DLQ** (LocalStack locally; `auctra-api/scripts/setup-localstack.sh` creates C1's):

```bash
aws sqs create-queue --queue-name auctra-<name>-properties-dlq --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION"
```

then the main queue with a redrive policy (`maxReceiveCount=5`) pointing at the DLQ, as in README Step 3.

**Register in the API** (operator token with `SourceManage` + `ScraperManage`):

```http
POST /api/v1/sources
{ "name": "C1 Bankeauction", "baseUrl": "https://www.bankeauctions.com",
  "description": "BankEAuctions (C1 India) live auctions" }
```

`201` → `data.id`, `data.code` = `C1_BANKEAUCTION` (derived from `name`; keep the name exact).

```http
POST /api/v1/scrapers
{ "sourceId": "<source id>", "name": "c1_bankeauction",
  "description": "C1 daemon + listener", "contractVersion": "1.0" }
```

`201` → `data.id`, `data.version`, `data.credential.keyId` + `data.credential.secret` (shown once) →
`C1_BANKEAUCTION_SCRAPER_CREDENTIAL=<keyId>.<secret>`.

```http
PATCH /api/v1/scrapers/<scraper id>
{ "version": 1, "nextRunAt": "2026-11-08T00:00:00.000Z", "scheduleIntervalSeconds": 86400 }
```

`nextRunAt` now (or past) makes the first run due at the daemon's next poll. The API moves it forward
on every close (full interval after a completed run, `min(interval, 1 h)` after a failed one).

**Run locally:**

```bash
python run.py c1bankeauction run --limit 10
```

```bash
INGESTION_SINK=http python run.py c1bankeauction daemon
```

```bash
INGESTION_SINK=http python run.py c1bankeauction listener
```

Then set `c1bankeauction: true` in `config/scrapers.yaml` and `python run.py scrapers` starts it with
the others.
