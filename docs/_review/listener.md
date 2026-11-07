# Listener review (scraper SQS consumer)

Reviewed at `5792a6b` (feat/active-auctions). Read-only review; nothing changed.

## 0. What "listener" can mean here

Nothing in the repo is named "listener". Long-running parts that wait on something:

| Process | What it waits on | Where | Notes |
|---|---|---|---|
| **Worker** (SQS consumer) | SQS messages, one per discovered listing | `scrapers/workers/`, `scrapers/workqueue/`, `scrapers/sources/baank_net/worker.py` | This is the listener this review covers |
| Daemon | Polls the Auctra API's runtime config every 5 min, then crawls | `scrapers/base/daemon.py`, `scrapers/sources/baank_net/daemon.py` | A scheduler/producer, not a listener |
| Supervisor | Starts and restarts `worker` + `daemon` child processes per enabled source | `scrapers/supervisor/` | Process manager |
| API workers | `newsletterEmail`, `newsletterProcessing` (SQS), `logShipper`, `runQueueWorker` | `auctra-api/src/workers/` | Belong to the API; unrelated to the scraper |

## 1. Current flow: message to outcome

```
supervisor (config/scrapers.yaml: baanknet: true)
  └─ python run.py baanknet worker  → scrapers/sources/baank_net/cli.py → worker.run_worker()

baank_net/worker.py  run_worker
  preflight (contract pin, API creds)                     run/preflight.py
  queue = create_property_work_queue(...)                 workqueue/factory.py → sqs.py
  scraper = BaankNetScraper(...)                          ← source object built inside the listener
  registry = WorkerSessionRegistry(open_session=scraper.open_worker_session)   workers/session.py
  heartbeat = VisibilityHeartbeat(...)                    workqueue/heartbeat.py
  PropertyWorkerLoop(queue, handle_batch, on_idle, on_stop).run()             workers/loop.py

loop.receive(max_messages=1)                              workers/loop.py:63
  → worker._dispatch_batch                                baank_net/worker.py
      poison body?           → dead_letter_poison_message            workers/processor.py
      registry.session_for(clientRunId)
          → scraper.open_worker_session                   baank_net/scraper.py:573
              checkpoint store, run identity, batch sink (HTTP), asset uploader,
              PropertyWorkQueueProcessor(process_listing = scraper._process_one_listing_ref)
              → WorkerRunSession
      session.processor handles the item                  workers/message_handler.py
          process_listing(listing, propertyDetailId, page)
              → baank_net/mapping/listing_pipeline.py: fetch property detail from baank.net,
                map → AuctionSubmission, upload documents/photos (ingestion/assets/uploader.py)
          serialize_record → BatchBuffer → PageHandoffCoordinator → POST /runs/{id}/batches
          per-message outcome written to processed store  workers/stores.py
          SQS delete / release / DLQ                      workqueue/sqs.py, workqueue/lease.py
  on_idle → registry.on_idle: DLQ reconcile, run completion
          → POST /runs/{id}/complete                      workers/session.py, handoff/run_lifecycle.py
```

So the listener does not only "receive and forward". **It does the source scraping work itself**: the
detail-page fetch from baank.net, mapping, and file uploads all run inside the worker process.

## 2. Dependency graph (every import edge out of the worker area)

Worker area = `scrapers/workers/*`, `scrapers/workqueue/*`, `scrapers/sources/baank_net/worker.py`.
About 4,800 lines including the supervisor.

**Generic modules (`workers/`, `workqueue/`) import:**

| From | Imported by | What |
|---|---|---|
| `config.settings` | processor, session, workqueue/factory, workqueue/sqs | `Settings` (whole app settings, incl. scraper settings) |
| `ingestion.v1.batching` | drain, message_handler, processor, recovery, session | `BatchBuffer`, `BatchMeta`, `BatchRunSummary` |
| `ingestion.v1.identity`, `ingestion.v1.serializer` | message_handler | `resolve_listing_identity`, `serialize_record` |
| `ingestion.v1.inventory` | session | completion policy |
| `models.auction` | processor | `AuctionSubmission` |
| `scrapers.base.exceptions` | failure_policy, message_handler, processor, workqueue/errors | `ScrapeError` |
| `scrapers.crawl.checkpoint`, `crawl.run_metrics` | processor, session, message_handler | `CheckpointStore`, `RunMetrics` |
| `scrapers.handoff` (+ `policy`, `run_lifecycle`) | drain, failure_policy, message_handler, processor, session | hand-off coordinator, run complete/fail |
| `scrapers.sinks.base`, `sinks.http_batch` | drain, message_handler, processor, session | `BatchSink`, `HttpBatchSink` |
| `services.auctra_api` (+ `.models`, `.errors`) | failure_policy, message_handler, processor, session | API errors, `BatchAcceptResult` |
| `utils.*` | many | atomic_json, identifiers, json_types, logger, http_client, interrupt_signals |
| `boto3`, `botocore` | workqueue/sqs | SQS |

**Source-specific entry (`baank_net/worker.py`) imports**, beyond the above:

- `scrapers.sources.baank_net`: `BaankNetConfig`, `BaankNetScraper`
- `scrapers.sources.baank_net.checkpoint_policy`: `list_awaiting_worker_checkpoints`
- `scrapers.sources.baank_net.run.preflight`: `validate_run_preflight`
- `scrapers.base.daemon_config`, `scrapers.crawl.local_checkpoint`

**Reverse edge:** `baank_net/scraper.py` builds `PropertyWorkQueueProcessor` and `WorkerRunSession`
(`scraper.py:573-644`), and `baank_net/run/lifecycle.py` reads `processor._processed_store` and
`processor._worker_control`.

Good: `workers/` and `workqueue/` never import `baank_net`. Not good: the place that wires them
together, and the per-message work, live inside the BaankNet scraper.

## 3. Message contract

`PropertyWorkItem` (`workqueue/models.py:15`), JSON on SQS:

| Field | Type | Notes |
|---|---|---|
| `schemaVersion` | int, must be 1 | |
| `kind` | `property` or `enumeration_complete` | |
| `clientRunId` | uuid | |
| `propertyDetailId` | string | source's own listing ID |
| `discoveredOnPage` | int > 0 | **page-based; assumes the source has page numbers** |
| `listing` | object, optional | trimmed listing row, shape is source-specific |
| `discoveredCount`, `enumerationIsComplete` | only for `enumeration_complete` | |

It is defined only in Python. There's no JSON schema, and there's no `source` field: the queue name
(`BAANK_NET_SQS_QUEUE_NAME`) is what says which source a message belongs to.

**Can a consumer in another repo process it without the scraper's source code? No.** To turn a
message into an Auctra record, the consumer must fetch the detail page from the source site and run
that source's mapping and file upload. That code is source-specific Python. So "run the listener from
a sibling repo" is only realistic in one of two forms:

1. **Same Python code, installed as a package** (`pip install auctra-scrapers` plus an entry point such as
   `auctra-listener --source baanknet`). The sibling repo runs it but doesn't reimplement it. It still
   needs every source's code and dependencies.
2. **Change what the message carries.** The daemon would fetch and map, then send the finished record.
   The listener would then be source-free: batch it, upload it, hand it off. That moves slow per-listing
   work (12 s pacing, two detail calls, downloads) from the worker into the daemon and changes the design.
   Not recommended now.

## 4. What C1 would need today

C1 has no worker. To get one without restructuring it would need to copy:
- `baank_net/worker.py` (428 lines);
- `open_worker_session` and the identity, sink, asset-uploader and checkpoint helpers from `scraper.py`;
- `checkpoint_policy.py` and `run/preflight.py`.

Plus a `discoveredOnPage` value, which C1 doesn't have: it walks states, price windows and offsets.
`docs/C1_DAEMON_WORKER_PLAN.md` estimates about 85% of that code is generic.

## 5. Problems (verified)

| # | Problem | Where |
|---|---|---|
| 1 | **The listener's entry point and session wiring live inside the BaankNet source.** No generic `run_worker(source)` exists, so each source must copy them | `baank_net/worker.py`, `baank_net/scraper.py:573-644` |
| 2 | **The processor is a facade over shared private state.** Free functions in `message_handler.py` and `drain.py` read its internals: `_state` (29×), `_logger` (30×), `_queue` (16×), `_client_run_id` (10×), `_settings` (11×), `_processed_store` (11×) and more. Its real interface is "everything" | `workers/message_handler.py`, `workers/drain.py`, `workers/session.py` |
| 3 | **Methods and attributes are swapped at runtime:** `processor._expected_enqueued_ids = ...`, `processor._check_worker_control = ...` and `handoff.before_attempt = ...`. The worker overwrites `processor._ownership_tracker`, guarded by `hasattr` | `workers/session.py:73,86-87`, `baank_net/worker.py:383-384` |
| 4 | **Ownership is tracked in five overlapping places:** lease stage, `ReceiptOwnershipTracker`, `released` flags, `in_flight_ids`, `pending_leases`. There are also two `WorkerControl` instances, the processor's own and the worker's | `workers/processor.py`, `workqueue/lease.py`, `baank_net/worker.py` |
| 5 | **Three shutdown implementations:** `ShutdownSignal`, `ShutdownController` and `_ShutdownGate`. `ShutdownSignal` raises `KeyboardInterrupt` from the signal handler at whatever line is running | `workers/shutdown.py:9,28`, `base/daemon.py:42`, `supervisor/runner.py:101` |
| 6 | **Defensive `getattr`/`hasattr` checks exist to tolerate test mocks** and hide real contract breaks | `workers/session.py`, `workers/message_handler.py` |
| 7 | **`SQS_MAX_MESSAGES_PER_RECEIVE` is ignored**; the value is hard-coded to 1 | `workers/loop.py:63`, `workers/drain.py:52` |
| 8 | **Dead code:** `_handle_message`, `_flush_due_batches`, `_release_remaining_in_receive_batch`, `assert_queue_available_for_run` | `workers/processor.py:153,216,242,260` |
| 9 | **`in_memory.py` is a test-only queue that sits in the production package** | `workqueue/in_memory.py` |
| 10 | **`session.py` (843 lines) mixes several jobs:** the run session, completion logic, DLQ reconcile and the session registry | `workers/session.py` |
| 11 | **Message contract:** Python-only, page-based, no `source` field | `workqueue/models.py` |
| 12 | **The listener imports full `Settings`**, so it needs scraper and source settings and `AWS_REGION` even for things it doesn't use | `config/settings.py` |

Behavioural bugs in this area are already listed in the main review (breaker/abort sends the rest of the
run to the DLQ, outcome-store errors use up receives, the start-of-run peek counts as a receive, and so on).
They are separate from the structure question.

## 6. Recommended minimal structure

Rename `workers/` and `workqueue/` to one dedicated `listener/` package, and move the generic wiring
out of `baank_net`. Only per-source behaviour stays in the source.

```
scrapers/
  listener/
    __main__.py        python -m scrapers.listener --source baanknet   (also: run.py baanknet worker)
    run.py             run_listener(source, settings): queue, heartbeat, loop, registry
                       (today's baank_net/worker.py, made generic)
    session.py         WorkerRunSession + open_session(source, client_run_id)
                       (today's scraper.open_worker_session, made generic)
    registry.py        WorkerSessionRegistry (split out of session.py)
    processor.py       one class with a real interface; message_handler/drain logic as its methods
    loop.py, failure_policy.py, stores.py, recovery.py, types.py
    queue/             today's workqueue/: base, sqs, lease, heartbeat, backoff, models, errors, factory
  sources/
    baank_net/         keeps only: process_listing(listing, item_id) → record | skip, and config
    c1_bankeauction/   same
tests/support/in_memory_queue.py   (moved out of production code)
```

What the listener asks of a source (no more than this):

```python
class ListenerSource(Protocol):
    name: str
    queue_name: str
    def process_listing(self, listing: JsonObject, item_id: str) -> AuctionSubmission | None: ...
    def asset_uploader(self, sink: BatchSink) -> RecordAssetUploader | None: ...
```

Steps, each one small:

1. **Move the code** from `workers/` and `workqueue/` into `listener/`, updating imports only.
2. **Move the generic parts** of `baank_net/worker.py` and `scraper.open_worker_session` into
   `listener/run.py` and `listener/session.py`, taking the source as a parameter. BaankNet's tests must
   pass unchanged.
3. **Give the processor a real interface** in place of the private reach-ins and runtime swaps.
   Use one shutdown flag with no `KeyboardInterrupt`.
4. **Generalise `discoveredOnPage`** into an optional `cursor` or `sequence` field, so C1 fits. Bump
   `schemaVersion` to 2, and keep reading v1.

**Running it from a sibling repo realistically needs:**
- the package installed (`pyproject.toml` already exists): add a `[project.scripts]` entry such as
  `auctra-listener = "scrapers.listener.__main__:main"`;
- a small listener-only settings class, so it doesn't need the daemon or source settings;
- the message schema published as JSON next to the ingestion contract, so the producer and consumer
  can change independently.

The sibling still runs this Python package, because processing a message needs the source code (section 3).
Making the listener truly source-free would mean the daemon sends finished records. That is a bigger
design change and is not recommended now.
