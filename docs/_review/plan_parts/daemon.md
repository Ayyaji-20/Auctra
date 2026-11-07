# Plan part: the daemon (BaankNet today, per-source target)

Repo `auctra-scrapers` @ `5792a6b`. Read-only research. Agreed target (option 3): shared code is
stateless black boxes with no decisions; each source owns its daemon and listener; one queue per
source; `config/scrapers.yaml` is the main on/off; the supervisor isolates failures per source.

Labels: **SHARED** = stateless mechanics, identical for every source. **PER-SOURCE** = a decision or
state; it moves to (or stays in) `scrapers/sources/<source>/`.

---

## 1. Daemon lifecycle today, step by step

Entry: `python run.py baanknet daemon` → `scrapers/dispatch.py:48` → registry `baanknet` →
`sources/baank_net/cli.py:79` `run_daemon(settings, source_config)` → `sources/baank_net/daemon.py:175`.

| # | Step | Where (file:line) | What happens |
|---|---|---|---|
| 1 | Preflight | `baank_net/daemon.py:187-190` → `run/preflight.py:17-49` | HTTP sink needs base URL + `BAANK_NET_SCRAPER_CREDENTIAL`; TARGETED mode refuses `end_page`/`max_pages`; contract schemas checked against the pin. Failure → `ScrapeError` escapes `run_daemon` → process exits 1 |
| 2 | Build runtime-config client | `daemon.py:192` → `base/runtime_config.py:127-146` | `GET /ingestion/me` client; caches the last good answer 60 s for retryable errors (`:152-164`); 401/403 never cached |
| 3 | Build cancellation maintenance | `daemon.py:197-204` → `:135-172` → `crawl/cancellation.py` | Coordinator over the source's checkpoint dir; needs an API client to confirm cancel |
| 4 | Build the crawl callback | `daemon.py:97-132` | Builds a probe scraper to get `checkpoint_dir` and `crawl_scope` |
| 5 | Loop: maintenance tick | `base/daemon.py:257-263` → `cancellation.py:241-264` | Every checkpoint in the dir: if `active` and idle ≥ `checkpoint_max_age_hours` (24) → `cancelling` → `POST /runs/{id}/fail` (sidecar `.cancel_req.json` keeps the idempotency key) → `cancelled` once the server is terminal. Errors are logged, loop continues |
| 6 | Loop: poll schedule | `base/daemon.py:264` → `:142-151` | Any exception → `None` (`WAIT_CONFIG_ERROR`) |
| 7 | Decide state | `base/daemon.py:104-118` | shutdown → exit; `None` → wait; status ≠ ACTIVE → wait; `nextRunAt` null or future → wait; else `RUN_CRAWL` |
| 8 | Wait | `base/daemon.py:155-166`, `:87-100` | Sleep `DAEMON_POLLING_INTERVAL_SECONDS` (300) in 1 s slices, checking `shutdown.requested` |
| 9 | Resume plan | `daemon.py:111-123` → `checkpoint_policy.py:194-224` | Newest checkpoint that is `active`, same source/scope/contract (`:84-97`), not idle ≥ 24 h. If it has `enumeration_complete` → `awaits_worker` → **return without crawling** (`:56-62`, `daemon.py:122`). Expired ones are only counted, not touched |
| 10 | Open the run | `daemon.py:61-81` → `scraper.enumerate_inventory` (`scraper.py:293`) → `run/lifecycle.py:443` `execute_crawl(drain_queue=False)` → `open_crawl_run_context` `:32-101` | (a) checkpoint store for `output/baank_net/checkpoints` (`wiring.py:34-48`); (b) identity: resume id → load + validate (`run/identity.py:43-63`), else **create checkpoint first** with a new UUID (`identity.py:66-92`); (c) **refuse** if `worker-recovery/<sha(clientRunId)>/*.json` exists (`lifecycle.py:40-44`); (d) `POST /ingestion/runs` with `Idempotency-Key = clientRunId` (`sinks/factory.py:61-76`), on replay `GET /runs/{id}` to refresh the sequence (`sinks/http_batch.py:49-67`); (e) store `crawl_run_id` in the checkpoint (`wiring.py:218-251`); (f) open SQS queue `auctra-baanknet-properties` (`wiring.py:124-132`); (g) **peek** the queue, refuse if messages from another run exist (`lifecycle.py:54`, `workers/processor.py:42-54`); (h) builds batch buffer + hand-off coordinator that daemon mode never uses (`lifecycle.py:84-101`) |
| 11 | Discovery walk | `discovery/walk.py:291-396` | Seeds progress from the checkpoint (`:308-320`), marks pages `1..last_completed_page` visited (`:336-343`), then page loop `:180-272` |
| 12 | Per page: cancel check | `walk.py:196-206` | Reloads checkpoint; `cancelling/cancelled` → `CrawlCancelledError` |
| 13 | Per page: fetch + parse | `walk.py:100-116` → `discovery/page.py:57-115` | POST listing page; `currentPage` must equal requested (`page.py:65-69`); anomalous page (malformed rows, short page before last, `totalPages=0` with `total>0`) → retry 3× with 2 s, then `ScrapeError` (`walk.py:212-233`); same ID set as an earlier page → retry, then after `repetition_threshold` (2) consecutive → stop `REPETITION_LIMIT_REACHED` (partial, `walk.py:235-250`) |
| 14 | Per page: enqueue (ledger) | `lifecycle.py:140-193` | Replay earlier `pending_enqueues` (`:370-386`); skip IDs already in `enqueued_ids`; **write `pending_enqueues` to the checkpoint** → `enqueue_many` to SQS (`workqueue/sqs.py:105-170`, 5 attempts) → move IDs to `enqueued_ids` |
| 15 | Per page: advance | `lifecycle.py:196-256` → `scraper.py:375-402` | Cancel check again; `next_page = page+1`, `discovery_progress_at = now`; daemon mode skips draining |
| 16 | Per page: policy gate | `lifecycle.py:253-256` → `daemon.py:31-50` | Polls `/ingestion/me` **every page**; unavailable or not ACTIVE → `CrawlPausedError` |
| 17 | Stop rule | `walk.py:166-177`, `json_guards.py:7-20`, `progress.py:27-29` | `page >= effective_end_page` → `PAGE_LIMIT_REACHED` (limited, incomplete); `total==0 && totalPages==0`, or `currentPage >= totalPages`, or 0 hits → `SOURCE_EXHAUSTED` (**complete**) |
| 18 | Seal + marker | `lifecycle.py:261-275` → `finish_enumeration` `:389-440` | Replay pending; refuse if `expected_ids_state == unknown`; `mark_enumeration_complete` (ledger sealed, `expected_unique_count = len(enqueued_ids)`, `is_complete` from discovery); **then** enqueue an `enumeration_complete` marker message |
| 19 | Back to loop | `base/daemon.py:170-199` | Paused/cancelled → loop immediately; other `ScrapeError` → log + sleep; success → sleep. Next poll: step 9 sees `enumeration_complete` → waits for the worker |
| 20 | Run closes | worker, not daemon | Worker completes the run; the API advances `nextRunAt` **only on complete** (`auctra-api crawlRunClose.service.ts:110,314-325`) |

---

## 2. Each piece: shared black box or per source

### 2.1 Shared black boxes (stateless, no decisions)

| Piece today | Proposed public interface | Module |
|---|---|---|
| Schedule loop (`base/daemon.py:226-275`), minus its exception policy | `run_schedule_loop(*, poll: Callable[[], RuntimeConfig \| None], on_due: Callable[[], None], on_tick: Callable[[], None] \| None, interval_seconds: int, shutdown: ShutdownFlag, logger) -> None`. Calls `on_tick`, polls, calls `on_due` when `is_due(runtime, now)`, sleeps. Any exception from `on_tick`/`on_due` is logged and followed by a sleep (the loop never dies) | `scrapers/base/schedule.py` |
| State decision (`base/daemon.py:104-118`) | `is_due(runtime: RuntimeConfig \| None, now: datetime) -> Due` (enum `DUE / NO_CONFIG / INACTIVE / NOT_SCHEDULED / NOT_YET`). Pure; it's the API's schedule meaning, identical for every source | same |
| Runtime config client (`base/runtime_config.py:22-170`) | `RuntimeConfigClient(service).fetch() -> RuntimeConfig`; build from a **credential**, not a scraper name | `services/auctra_api/runtime_config.py` |
| Shutdown (`ShutdownController` `base/daemon.py:41-50`, `workers/shutdown.py`, `supervisor/runner.py:101-110`) | `ShutdownFlag`: `.install()` (SIGINT/SIGTERM → set flag, **no** `KeyboardInterrupt`), `.requested`, `.sleep(seconds) -> bool` (sliced, returns early on stop) | `utils/shutdown.py` |
| JSON file persistence (`local_checkpoint.py:62-174` mechanics, `atomic_json`, `file_lock`) | `JsonFileStore(dir)`: `read(key) -> dict \| None`, `create(key, data)`, `update(key, fn: dict -> dict) -> dict \| None` (locked read-modify-write), `keys() -> list[str]`, `delete(key)` | `utils/json_store.py` |
| Queue send (`workqueue/sqs.py:105-182`) | `WorkQueue.send_many(bodies: list[JsonObject]) -> None` (opaque JSON, partial-failure retries); `.depth() -> (visible, in_flight)` | `scrapers/workqueue/` |
| Run start / get / fail | `IngestionService.start_run(request, idempotency_key)`, `get_run(id)`, `fail_run(id, request, idempotency_key)` (exist) | `services/auctra_api/` |
| Request builders | `build_run_start_request`, `build_fail_request` (exist) | `ingestion/v1/envelope.py` |
| Contract check | `verify_schemas_exist(settings)` (exists) | `ingestion/v1/validation.py` |
| HTTP fetch with pacing | `BaseScraper.fetch(path, *, method, body, pace)` | `scrapers/base/scraper.py` |
| Exit code numbers | `SUCCESS=0, RUNTIME_FAILURE=1, CONFIG_FAILURE=2, PARTIAL=3, SKIPPED, INTERRUPTED` | `scrapers/base/exit_codes.py` |
| Supervisor | start/stop processes, per-source isolation (section 5) | `scrapers/supervisor/` |

### 2.2 Per source (decisions and state), BaankNet target locations

| Piece today | Why it's a decision/state | Target in `sources/baank_net/` |
|---|---|---|
| `daemon.py` wiring, `build_run_crawl`, `run_one_crawl`, `build_should_continue` | when to pause mid-crawl, which policy check per page | `daemon.py` (entry + `on_due`) |
| `checkpoint_policy.py` (resume plan, max age, `awaits_worker`) | resume rules | `daemon.py` or `resume.py` |
| `crawl/checkpoint.py` `CrawlCheckpoint` (ledger, statuses, `reconcile_checkpoint_transition`) | state shape + transition rules; page-based (`next_page`) | `checkpoint.py` (stored via `JsonFileStore`). Largest copy cost for a 2nd source: candidate to share later once C1 proves it needs the same ledger |
| `crawl/local_checkpoint.py` domain methods (`finalize`, `request_cancellation_if_expired`, `mark_cancelled`) | status rules | `checkpoint.py` |
| `crawl/cancellation.py` (24 h idle → fail run) | cancel policy, message text | `maintenance.py` |
| `crawl/run_state.py` (visited pages, fingerprints) | page-walk state | `discovery/` |
| `run/identity.py`, `run/wiring.py` (`bind_server_crawl_run`, sequence alignment) | run identity + sequence rules | `run.py` (daemon/listener shared within the source) |
| `run/lifecycle.py` open/enqueue/seal (`:32-193`, `:370-440`) | ledger protocol, marker | `daemon.py` |
| `run/lifecycle.py` drain/close parts (`:104-137`, `:261-351`) | listener/one-shot flow | listener / `run_command.py` |
| `discovery/*`, `request_builder.py`, `json_guards.py` | site paging, anomaly and stop rules | unchanged |
| `run/preflight.py` (credential name, TARGETED vs caps) | source rules | `preflight.py` (calls shared `verify_schemas_exist`) |
| `run/policy.py`, `run/outcome.py`, `run/command.py` | exit-code mapping, one-shot flow | `run_command.py` |
| `workqueue/models.py` `PropertyWorkItem` (`discoveredOnPage`, marker) | message format | `messages.py` |
| `config.py`, `config_loader.py` (queue name, pacing, caps) | source config | unchanged |

---

## 3. Daemon ↔ worker coupling today (same host, same disk)

| Shared thing | Path / channel | Daemon | Worker | Notes |
|---|---|---|---|---|
| Checkpoint | `output/baank_net/checkpoints/<clientRunId>.json` + `.json.lock` | creates; writes pages, `pending_enqueues`, `enqueued_ids`, `crawl_run_id`, `enumeration_complete`; maintenance → cancelling/cancelled | writes outcomes, `processing_progress_at`, `last_accepted_batch_sequence`, `dead_lettered_count`, `completed` | Locked read-modify-write; **requires both processes on one filesystem** |
| Outcome store | `<clientRunId>.processed.json` (`wiring.py:51-57`) | not used in daemon mode | writes per-listing outcomes | |
| Submission journal | `checkpoints/worker-recovery/<sha>/batch-*.json` (`wiring.py:151-162`, `worker.py:76`) | **refuses to open a run if any file exists** (`lifecycle.py:40-44`) | writes "prepared" per batch | Blocks the daemon during normal worker activity (known bug) |
| Cancel sidecar | `<clientRunId>.cancel_req.json` | maintenance writes | — | |
| Complete sidecar | `<clientRunId>.complete_req.json` | — | `handoff/run_lifecycle.py` | |
| Queue | SQS `auctra-baanknet-properties` (`config.py:32`, env `BAANK_NET_SQS_QUEUE_NAME`) | sends items + `enumeration_complete` marker; peeks at run start | receives | |
| Resume policy | `checkpoint_policy.list_awaiting_worker_checkpoints` | — | idle recovery (`worker.py:111-119`) | worker imports daemon policy |
| API run | same `clientRunId`, idempotent `POST /runs` | starts | re-attaches | same credential |

**Per-source rule:** each source's daemon and listener pair keeps this coupling **inside its own
folder** (`output/<source>/checkpoints`, its queue, its credential). Nothing is shared across
sources. To do: remove the legacy shared dir fallback `INGESTION_CHECKPOINT_DIR=output/checkpoints`
(`wiring.py:37-47`); keep both processes of one source on one host (document it).

---

## 4. Edge cases: today's behaviour and the target

| # | Case | Today | Target (per-source daemon) |
|---|---|---|---|
| 1 | Runtime config fetch fails (network/5xx) | `poll_runtime_config` returns `None` → wait 300 s (`base/daemon.py:147-151`); cached value used up to 60 s (`runtime_config.py:160-163`) | same (shared loop) |
| 2 | Runtime config 401/403 | Not cached; `None` → waits forever, logs a stack trace every 5 min | same, but log once per state change; report "credential rejected" clearly |
| 3 | Source inactive | `WAIT_INACTIVE`; mid-crawl → `CrawlPausedError` at next page, checkpoint stays active | same |
| 4 | `nextRunAt` null / future | wait (`runtime_config.py:36-42`) | same |
| 5 | After a FAILED/CANCELLED run | API advances `nextRunAt` only on complete → `nextRunAt` stays in the past → **new run starts at the next poll (5 min)**, no backoff | per-source decision: back off after N failed runs in a row (e.g. 1 h), or ask API to advance on fail |
| 6 | Resume a stale checkpoint | ≥ 24 h idle → ignored as "expired" (counted only); maintenance later marks it cancelling → fail run | same; message text uses the configured hours (today fixed "24 hours", `cancellation.py:148`) |
| 7 | Enumeration done, worker still draining | `awaits_worker` → daemon skips (`checkpoint_policy.py:56-62`) | same |
| 8 | Crash mid-page (kill -9) | atomic writes keep the checkpoint valid; resume restarts at `next_page`; IDs already in `enqueued_ids` skipped | same |
| 9 | Crash after `pending_enqueues` saved, before SQS send | replayed on next page or at seal (`lifecycle.py:370-386`) | same |
| 10 | Crash after SQS send, before `enqueued_ids` saved | replay sends a **duplicate message**; worker dedupes by outcome store | same; document "at-least-once" |
| 11 | Crash after seal, before marker sent | daemon then always skips (`awaits_worker`); worker idle recovery finds the sealed checkpoint (`worker.py:111-128`) and closes the run | same |
| 12 | SQS send fails | 5 attempts with backoff (`sqs.py:126-182`) → `WorkQueueError` (a `ScrapeError`) → run stays active, daemon sleeps, resumes and replays pending | same |
| 13 | Same ID on two pages / twice on one page | page-local dedupe (`scraper.py:197-217`); cross-page via `enqueued_ids` | same |
| 14 | Cancellation requested mid-crawl | checked twice per page (`walk.py:196-206`, `lifecycle.py:208-212`) → `CrawlCancelledError` → loop continues | same; only source is idle expiry (no manual cancel command in `tools/checkpoints.py`) |
| 15 | 24 h idle | maintenance only runs **between** crawls (`base/daemon.py:257`), fine since a crawl updates progress every page | same |
| 16 | Run start replay | `Idempotency-Key = clientRunId`, body stable (`started_at` from checkpoint) → 200 replay + `GET /runs` refresh | same; **check replayed `status`**: today a resumed checkpoint whose server run is already FAILED/CANCELLED still enumerates (`http_batch.py:49-67` ignores `status`) |
| 17 | `RUN_NOT_FOUND` / 401 / 403 at run start | `AuctraApiError` → `ScrapeError("Cannot open ingestion batch sink")` (`wiring.py:120-121`) → retried every poll; checkpoint already created, so the same `clientRunId` is reused | same; for RUN_NOT_FOUND on resume, abandon that checkpoint and start fresh |
| 18 | Contract pin mismatch | preflight raises → `run_daemon` exits 1 → supervisor restarts 5× → **stops every source** | daemon exits with CONFIG_FAILURE (2); supervisor doesn't restart a config failure and stops only this source |
| 19 | Disk full / lock timeout (60 s) | `OSError`/`TimeoutError` are not `ScrapeError` → escape `handle_run_crawl` → **daemon process crashes** | shared loop logs + sleeps; source decides retry |
| 20 | SIGTERM / SIGINT | `run_daemon` passes its own controller, so `run_daemon_loop` **never installs handlers** (`base/daemon.py:246-247`, `daemon.py:196`). SIGINT (what the supervisor sends) → default `KeyboardInterrupt` at any line; SIGTERM (docker/systemd) → **immediate kill**, no cleanup; `shutdown.requested` is never set by a signal, so the per-page shutdown check (`daemon.py:40`) and pacing stop never fire | `ShutdownFlag.install()` in the entry point; stop at the next page boundary or pacing sleep |
| 21 | Page with fewer rows than page size (not last page) | anomalous → 3 tries → `ScrapeError` → resume same page next poll | same |
| 22 | Listings disappear mid-crawl (bug 9) | page shift: an item moves to an already-read page, never seen; run still `SOURCE_EXHAUSTED` → `isComplete=true` → API may mark it stale | record first page's `total`; at the end compare `discovered_count` with it; short → `isComplete=false` (source decision) |
| 23 | `start_page > 1` (bug 10) | preflight checks only `end_page`/`max_pages` (`preflight.py:26-37`, `config.py:129-138`) → run reports complete | treat `start_page > 1` as bounded (incomplete) |
| 24 | `max_pages` / `end_page` / DEVELOPMENT | `PAGE_LIMIT_REACHED` → limited, `isComplete=false`; TARGETED refuses caps | same |
| 25 | Empty source (`total=0`) | `SOURCE_EXHAUSTED` → `isComplete=true` with 0 discovered → API `RUN_COVERAGE_MISMATCH` doesn't catch 0=0 → **every listing of that source may go stale** | treat 0 discovered as incomplete unless the source config allows empty |
| 26 | Foreign run messages in the queue | peek at run start (`processor.py:42-54`) refuses; the peek itself counts as a receive (moves messages toward the DLQ) | drop the peek; rely on the run-scoped ledger + worker dedupe |
| 27 | Worker recovery files present | daemon refuses to open the run (`lifecycle.py:40-44`) even during normal worker activity | daemon must not depend on listener's journal; journal stays listener-only |
| 28 | Scope/config changed between runs | old checkpoint fails `validate_for_resume` → treated as not resumable, starts a new run; old one expires later | same |
| 29 | Two daemons for one source | nothing prevents it; both can create runs and race on the queue | per-source PID/lock file in `output/<source>/daemon.lock` |

---

## 5. Supervisor and per-source on/off

**Today** (`scrapers/supervisor/*`):

- `config/scrapers.yaml`: `scrapers: {baanknet: true}`; unknown names rejected (`config.py:44-51`).
- `jobs.py:9,29-38`: each enabled source → two children `run.py <source> worker` then `run.py <source> daemon`.
- `runner.py:22-99`: restart budget **5 per child label for the whole supervisor lifetime**, fixed 1 s delay; on the 6th exit `_restart_child` returns False → `run_supervisor` returns → `finally: stop_children(all)` (`runner.py:55,62`). **One failing source stops every source.**
- Stop: SIGINT to each child, wait 180 s (`SUPERVISOR_GRACEFUL_WAIT_SECONDS`), then terminate, then kill (`processes.py:70-93`).

**Target:**

| Change | Detail |
|---|---|
| Isolation | budget exhausted for `<source>.<role>` → stop **that source's** daemon and listener, log an error, keep the others running; supervisor exits only on signal or when no source is left |
| Budget | sliding window (e.g. 5 restarts per 30 min) with backoff 1 s → 2 → 4 … 60 s, so rare crashes over weeks don't add up |
| Config failures | child exit code 2 (CONFIG_FAILURE) → don't restart; stop that source |
| On/off | unchanged: `scrapers.<name>: true/false` in `config/scrapers.yaml` stays the single switch; roles become `listener` + `daemon` (`worker` kept as an alias in each source CLI) |
| Entry | `run.py <source> daemon` → `dispatch.py` → `registry.SOURCES[<source>]` → `sources/<source>/cli.py main` → `daemon.main()` building its scraper, `ShutdownFlag`, and calling `run_schedule_loop(...)` |

A source's `daemon.py` after the change (shape):

```python
def main() -> int:
    settings, config = Settings(), load_config()
    preflight(settings, config)                         # source rules + shared verify_schemas_exist
    shutdown = ShutdownFlag(); shutdown.install()
    runtime = RuntimeConfigClient.for_credential(settings, CREDENTIAL_ENV)
    run_schedule_loop(
        poll=runtime.fetch_or_none,
        on_due=lambda: crawl_once(settings, config, shutdown),   # source flow: resume, walk, ledger, seal
        on_tick=lambda: expire_idle_runs(settings, config),       # source maintenance
        interval_seconds=settings.daemon_polling_interval_seconds,
        shutdown=shutdown, logger=get_logger("<source>.daemon"),
    )
    return SUCCESS
```

---

## 6. Things to confirm in the API

- `nextRunAt` advances only on complete (`crawlRunClose.service.ts:110`); decide backoff after failures (edge 5).
- No guard against `isComplete=true` with 0 discovered (edge 25).
- Run-start replay of a terminal run returns its terminal `status`; scraper should refuse to enumerate it (edge 16).
