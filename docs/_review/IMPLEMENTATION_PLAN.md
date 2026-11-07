# Scraper refactor: implementation plan

Repo `auctra-scrapers` @ `5792a6b`, API `auctra-api` @ `9298829`. Plan only; nothing built yet.

Detail behind each section:

| File | Covers |
|---|---|
| [plan_parts/daemon.md](plan_parts/daemon.md) | BaankNet daemon traced step by step, shared vs per source, 29 edge cases, supervisor |
| [plan_parts/listener.md](plan_parts/listener.md) | the queue black box API, where every current listener piece goes, 26 edge cases + crash at each step |
| [plan_parts/c1.md](plan_parts/c1.md) | C1 daemon + listener design, 35 edge cases, 14 bugs, tests, rollout |
| [SCRAPER_REVIEW.md](SCRAPER_REVIEW.md), [dead_code.md](dead_code.md) | review findings and verified dead code |

---

## 1. What we agreed

1. **Shared code = black boxes.** Small modules with a small public interface that do one generic job,

   hold no run state and make no decisions. They never import a source.
2. **Each source owns its daemon and listener**: its run flow, checkpoint, queue message format,

   failure rules and completion rule. Sources never import each other. Changing C1 can't affect
    BaankNet.
3. **Each source has its own processes and its own SQS queue (+ DLQ).** 10 sources = 10 independent

   daemon/listener pairs; one busy source can get more listener processes on its queue.
4. `config/scrapers.yaml` **stays the single on/off switch** (`baanknet: true`, `c1bankeauction: false`).
5. **The listener stays in this repo**, written as a black box so it *could* move later (not planned).
6. **The supervisor isolates failures:** a source that keeps crashing stops only itself.

This is the standard "library runs the loop, your handler decides" pattern (AWS Lambda + SQS, Celery,
Sidekiq, Spring `@SqsListener`).

---

## 2. Target structure

```
config/settings.py, scrapers.yaml          shared settings; on/off per source
utils/                                     black boxes: http_client, binary_http, retry, rate_limiter,
                                           shutdown (NEW), json_store (NEW), file_lock, atomic_json,
                                           datetime_utils, logger, indian_states
services/auctra_api/                       black box: Auctra API client, runtime config client,
                                           asset uploader (moved from ingestion/assets/)
ingestion/v1/                              black box: contract serializer, validation, hashes, BatchBuffer
models/                                    AuctionSubmission (the record)
scrapers/
  base/
    scraper.py                             BaseScraper: fetch(pace=), logger, settings; discover, process_listing
    schedule.py                            run_schedule_loop, is_due      (NEW, from base/daemon.py)
    exit_codes.py, exceptions.py
  workqueue/                               black box: run_consumer, Message, Done/Retry/DeadLetter/Hold,
                                           MessageQueue protocol, SqsQueue   (stdlib + boto3 only)
  supervisor/                              per-source isolation, roles daemon + listener
  registry.py, dispatch.py
  sources/
    baank_net/
      scraper.py, request_builder, discovery/, mapping/, detail_*, asset_kind, urls, config   (site)
      messages.py                          its queue message format
      checkpoint.py                        its checkpoint + ledger (was crawl/checkpoint.py)
      daemon.py                            its crawl flow on run_schedule_loop
      listener/                            its handler, run session, failure rules, outcome store,
                                           completion (was scrapers/workers/ + worker.py)
      run_command.py, preflight.py, cli.py
    c1_bankeauction/
      (existing site files) + messages.py, checkpoint.py, daemon.py, listener.py   (NEW)
      run.py (one-shot), cli.py
tests/support/                             fake queue, fake API (moved out of production code)
```

Folders that disappear: `scrapers/workers/`, `scrapers/crawl/`, `scrapers/handoff/` and
`baank_net/run/`. Their generic parts become the black boxes above; their decision parts move into
`sources/baank_net/`. `scrapers/sinks/` folds into each source's listener/run command (the HTTP
delivery is the API client; local JSON output is a few lines per source).

---

## 3. The shared black boxes

Each one exports its public names from its module; anything starting with `_` is never used outside.
Each is tested only through its public interface.

| Box                                              | Public interface                                                                                                                                                                   | Hides / guarantees                                                                                                                                                                              | Never does                                                 |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| HTTP `utils/http_client`, `binary_http`, `retry` | `HttpClient.get/post`, `download_bytes`, `put_bytes`; errors keep the **HTTP status**                                                                                              | timeouts, network retries incl. dropped connections, size limits, one retry loop, one retryable-status list                                                                                     | decide what a 404 means                                    |
| Shutdown `utils/shutdown`                        | `ShutdownFlag.install()`, `.requested`, `.sleep(s) -> bool`                                                                                                                        | SIGINT/SIGTERM set a flag; **no** `KeyboardInterrupt`                                                                                                                                           | stop code mid-line                                         |
| File store `utils/json_store`                    | `JsonFileStore(dir).read/create/update(fn)/keys/delete`                                                                                                                            | atomic write, file lock, temp cleanup                                                                                                                                                           | know what's inside the JSON                                |
| API client `services/auctra_api`                 | `start_run`, `get_run`, `submit_batch`, `complete_run`, `fail_run`; `RuntimeConfigClient(credential).fetch()`; `AssetUploader.upload(...)`                                         | auth, idempotency keys, envelope, typed errors (retryable flag)                                                                                                                                 | decide retries beyond one request                          |
| Contract `ingestion/v1`                          | `serialize_record`, `validate`, `BatchBuffer`, hash functions                                                                                                                      | schema rules; hashes byte-identical to today                                                                                                                                                    | any I/O                                                    |
| Schedule `scrapers/base/schedule`                | `run_schedule_loop(poll, on_due, on_tick, interval, shutdown)`, `is_due(runtime, now)`                                                                                             | the API's schedule meaning; loop never dies on an exception                                                                                                                                     | decide how to crawl                                        |
| BaseScraper `scrapers/base/scraper`              | `fetch(..., pace=LISTING|DETAIL)`; child implements `discover()`, `process_listing()`                                                                                              | pacing, request logging                                                                                                                                                                         | run, queue or checkpoint anything                          |
| Queue `scrapers/workqueue`                       | `send_many(bodies)`; `run_consumer(queue, handler, settings, shutdown)`; handler returns `Done` / `Retry(delay, pause)` / `DeadLetter(reason)` / `Hold` then `message.settle(...)` | receive + long poll, heartbeat for every unsettled message, delete only after `Done` (or after DLQ send), graceful stop, optional concurrency; imports only stdlib + boto3 (enforced by a test) | parse messages, batch, count retries, know sources or runs |
| Supervisor `scrapers/supervisor`                 | `python run.py scrapers`                                                                                                                                                           | starts `daemon` + `listener` per enabled source; restart with backoff; isolates failures                                                                                                        | know what a source does                                    |

**Why** `Hold`**:** today a message is deleted only after the batch holding its record is accepted by
the API. `Hold` + `settle()` keeps that guarantee without putting batching policy in the box
(standard "manual acknowledgement": Spring `Acknowledgment`, Kafka manual commit, Celery
`acks_late`). C1 doesn't need it: it sends one record per batch and returns `Done`.

---

## 4. How it runs

```
config/scrapers.yaml ── supervisor ──┬── run.py baanknet daemon    ─► baanknet queue ─► run.py baanknet listener
                                     └── run.py c1bankeauction daemon ─► c1 queue   ─► run.py c1bankeauction listener
```

**Daemon (per source):** every 5 min `run_schedule_loop` asks the API's runtime config → when due,
the source's `on_due` resumes its open run or starts one → walks listings with `scraper.discover()`
→ records each listing in its checkpoint ledger, then sends it to its queue → at the end sends a
"discovery finished" message with counts and whether discovery was complete.

**Listener (per source):** `run_consumer` receives from the source's queue and calls the source's
handler → handler checks the run, calls `scraper.process_listing()` (detail fetch + mapping, or
skip), uploads files, submits the record → returns `Done` / `Retry` / `DeadLetter` / `Hold` → when
every listing has an outcome and discovery is finished, the handler completes the run.

**Scaling:** each process runs its own copy of the loop; nothing is central. BaankNet stays at one
listener (its run state is on local disk); C1's listener keeps its own state file and never reads the
daemon's checkpoint, so its two processes could run on different machines.

---

## 5. Order of work

Each step is one commit (or a small set), keeps the full suite green, and changes no behaviour
unless it's marked **✱** (intended change, own commit, own test).

### Phase 0: baseline

1. Regenerate the contract pin from the API (full `manifest.pin.json`, incl. per-schema checksums) →

   suite 100% green (today 12 fail on the pin).
2. Move pytest + its dependencies to `requirements-dev.txt`; declare `referencing`.

### Phase 1: dead code

3. Remove the 35 verified unused items, 3 imports, 4 dead branches ([dead_code.md](dead_code.md)).
4. Move test-only code to `tests/support/` (in-memory queue, `e2e_reconcile`); delete test-only paths

   no workflow needs (legacy `BaseScraper.run`, `dead_letter()`, `authoritative_recover_fn`).

### Phase 2: shared black boxes (built next to the old code, then switched over)

5. HTTP: one retry loop, one retryable-status list, one header helper; fetch errors keep the HTTP status.
6. `utils/shutdown.ShutdownFlag`, `utils/json_store.JsonFileStore`, one ISO date parser, shared exit codes.
7. `BaseScraper.fetch(pace=)`; BaankNet's copied `fetch` and C1's `_PacedLimiter` removed.
8. `scrapers/base/schedule.py` (`run_schedule_loop`, `is_due`), `RuntimeConfigClient` by credential.
9. `scrapers/workqueue` box: `consumer.py`, `message.py`, `queue.py`, `SqsQueue` from explicit config,

   with its own tests and the import-rule test. Nothing uses it yet.

### Phase 3: BaankNet owns its flow (no behaviour change; BaankNet tests change only imports)

10. Message format → `baank_net/messages.py`; checkpoint, cancellation and resume policy →

    `baank_net/checkpoint.py`; `run/*` → `baank_net/`.
11. `scrapers/workers/` + `worker.py` → `baank_net/listener/`.
12. BaankNet listener switched to `run_consumer` (leases → `Hold`/`settle`); daemon switched to

    `run_schedule_loop`. Old loop, lease, tracker and heartbeat code deleted.

**Status (phase 3 done in part):**
- Steps 10–11 are done.
- Step 12 is only partly done:
  - BaankNet's queue client (`baank_net/work_queue/sqs.py`) now runs on the shared `SqsQueue`, so the repo has one SQS implementation.
  - The switch of BaankNet's listener and one-shot drain to `run_consumer` (leases → `Hold`, deleting loop, heartbeat and tracker) **moves to phase 5**, because it can't keep today's behaviour:
    - signals would stop raising `KeyboardInterrupt`;
    - unsettled messages would be released when processing stops;
    - a single stale receipt would count as lost instead of failing the heartbeat tick;
    - delete or release errors would be logged instead of raised;
    - transient receive errors in the one-shot drain would be retried.

  These are the phase 5 fixes anyway, so the two land together. The daemon also keeps `ShutdownController` until phase 5.

### Phase 4: supervisor

13. ✱ Failure isolation: a source that runs out of restarts stops only itself; restart budget per

    30-min window with backoff (1 s → 60 s); exit code 2 (config failure) isn't restarted.
14. Roles `daemon` + `listener`; `worker` kept as an alias (VM and supervisor keep working).

**Status: done** (`f9b5720`, `08e9c5a`). A source whose child exits with code 2, or more than 5 times
in 30 minutes, has its daemon and listener stopped; other sources keep running. The supervisor exits
on a signal or when no source is left (with the last failure code).

### Phase 5: behaviour fixes (✱ each its own commit and test)

| Fix | Today |
|---|---|
| Daemon installs its signal handlers | SIGTERM kills it outright; SIGINT raises at any line |
| Stop signal finishes the current message | `KeyboardInterrupt` mid-write |
| Circuit breaker / run abort pauses receiving (`Retry(pause=…)`) | releases every message with 0 delay → rest of run in the DLQ |
| Outcome-store error doesn't burn receive counts | messages cycle into the DLQ |
| No start-of-run peek | peek counts as a receive |
| One stale receipt doesn't fail the whole heartbeat | escalates to "ownership lost" |
| Ack-count mismatch settles the leases | run can never complete |
| Lock timeout / disk full is logged and retried | crashes the daemon |
| Empty source (`total=0`) reports incomplete | `isComplete=true` with 0 discovered |
| Run-start replay of a finished run isn't re-enumerated | enumerates a terminal run |
| `SQS_MAX_MESSAGES_PER_RECEIVE` honoured | hard-coded to 1 |
| Recovery files of one side don't block the other; failed hand-off can be reconciled | run blocked until manual file deletion |
| Slow request replay (`409` in progress) retried | treated as permanent |

Product decisions needed before fixing (section 7): crawl completeness when listings shift (bug 9),
`start_page > 1` (bug 10), reserve-price fallback (bug 11), CDN 403 dropping documents (bug 12).

**Status: done**, one commit each:

| Commit | Fix |
|---|---|
| `1a006eb` | One `ShutdownFlag` in BaankNet (no `KeyboardInterrupt` from signals); `run_daemon` installs its handlers |
| `82793d7` | Listener and one-shot drain on `run_consumer`. BaankNet's delete/release calls settle the held message through `HeldMessageQueue`; leases and ownership tracking stay BaankNet's batching logic. Old loop, visibility heartbeat and their unit tests removed |
| `2c7de49` | Abort / tripped breaker: message waits the max backoff, receiving pauses as long; abort reported once |
| `a8a3a5d` | Outcome-store error pauses instead of cycling messages |
| `0b37fa5` | No peek: a new run refuses a non-empty queue (depth); a resumed run isn't checked |
| `6ab9333` | Inconsistent batch acknowledgement settles its records as failed |
| `7433c6b` | Schedule loop logs and retries any poll/crawl exception (lock timeout, full disk) |
| `d0c417f` | Nothing discovered → `isComplete=false` (`nothing_discovered`) |
| `722cb6e` | Replay of a COMPLETED/FAILED server run: checkpoint closed, not enumerated |
| `720c6f5` | `SQS_MAX_MESSAGES_PER_RECEIVE` honoured (default 10) |
| `902e2e5` | Daemon ignores the listener's in-flight journal; listener re-checks instead of blocking until restart; `checkpointctl reconcile` |
| `9dc1a2f` | Idempotency conflicts a retry resolves are retried; `IDEMPOTENCY_KEY_REUSED` stays permanent |

Not done: "one stale receipt doesn't fail the whole heartbeat". The consumer reports each lost
message, but BaankNet still stops and preserves its runs on any lost message, because a lost record
that sits in a pending batch would otherwise be submitted twice. Bugs 9–12 wait for the product
decisions above.

### Phase 6: C1 ([plan_parts/c1.md](plan_parts/c1.md))

15. `messages.py` (listing + discovery-finished, with `source` and `schemaVersion`), `checkpoint.py`

    (cursor `{state, leafIndex, offset}` + ledger of event numbers).
16. `daemon.py`: state → price split → offset, 60 s pacing, resume the open run (never start a

    second), checkpoint after every page, discovery-complete rule (every state clean, no cap, gap
      within tolerance), fail runs older than the max age.
17. `listener.py`: handler (cancelled-run check, detail fetch 10 s, map or skip with reason, NIT zip →

    safe unzip → upload PDFs as NOTICE, one record per batch, own outcome file), completion.
18. CLI `run | daemon | listener`; `run.py` one-shot rebuilt on the same steps; HTTP sink allowed.
19. C1 bug fixes (14 listed in the C1 part: no-state gap, cap detection by text, NIT failure changing

    the hash, deadline fallback, PIN false match, zip size check, second paging pass…).
20. Isolation test: `c1_bankeauction` imports nothing from `baank_net`, and the reverse.

### Phase 7: docs and rollout

21. `docs/ADDING_A_SOURCE.md`, C1 runbook, README, update `C1_NEXT_STEPS_PLAN.md` and the BaankNet docs

    to the new layout; delete `docs/_review/` working files once merged.
22. Staging: create C1 queue + DLQ, register the source/scraper/schedule, one-off "by state vs whole

    site" check, full run with BaankNet on too, kill/restart each process mid-run once, record evidence.
23. Production: register, enable `c1bankeauction: true`.

**Verification after every step:** full test suite; after phases 3–4 also a local end-to-end BaankNet
run (`run.py baanknet run` with the local sink and with the HTTP sink against the local API) to show
identical output to before the change.

---

## 6. Key edge cases (summary)

Full lists with today's vs target behaviour are in the plan parts (daemon 29, listener 26 + crash at
each step, C1 35).

| Case | Target behaviour |
|---|---|
| Crash at any point in the listener | message wasn't deleted → SQS redelivers → idempotency keys make the resubmission safe |
| Crash between checkpoint write and enqueue | ledger marks the listing pending; resume re-sends it; listener dedupes by item id |
| Same message delivered twice | handler checks its outcome store / API idempotency; no duplicate record |
| Site or API down for a while | handler returns `Retry(delay, pause)` → listener pauses, messages keep their receive counts |
| Auth revoked / run deleted on the API (401/403/`RUN_NOT_FOUND`) | handler aborts the run once, pauses; no DLQ flood, no repeated failure reports |
| Unparseable or wrong-version message | `DeadLetter("POISON")`; during a rolling deploy, newer versions are released for the new listener |
| Daemon on, listener off | messages wait in the queue (14-day retention); run stays open; resumes when the listener starts |
| Listener on, daemon off | listener idles; a run without "discovery finished" is owned by the daemon (resume or fail after max age) |
| Source switched off mid-run | its processes stop; queue and checkpoint keep the run; switching it back on resumes |
| One source crash-loops | supervisor stops only that source; others keep running |
| Run longer than the schedule (C1 10–11 h vs 24 h) | the API keeps `nextRunAt` in the past while a run is open; the daemon resumes, never starts a second run |
| Failed run | API doesn't advance `nextRunAt` → daemon retries at the next 5-min poll (decision below) |

---

## 7. Decisions needed from you

| # | Decision | Proposed |
|---|---|---|
| 1 | After a **failed** run, the API leaves `nextRunAt` in the past, so a new run starts within 5 min, over and over if the site is down | Scraper-side backoff after a failed run (30 min → 2 h → 6 h), no API change |
| 2 | C1 deadline when the detail page only has a date | `None` (a guessed end-of-day could make a buyer miss it) |
| 3 | C1 auctions with no state (the 20-auction gap) | tolerance rule now; decide on a "no state" sweep after the one-off check |
| 4 | Max age of an open run before the daemon fails it | 36 h (C1 normal run 10–11 h, schedule 24 h) |
| 5 | BaankNet bug 9 (listings shifting pages mid-crawl) | report `isComplete=false` when seen < site total |
| 6 | BaankNet bugs 10–12 (`start_page>1` complete, reserve-price fallback, CDN 403 drops documents) | `start_page>1` = incomplete; reserve price only from `reservePrice`/`auctionPrice`; retry CDN 403 once, keep the document ref on failure |
| 7 | Stale marking for C1 | not possible today (API only checks city/bank-scoped runs); out of scope |

---

## 8. Risks and rollback

- **Phase 3 is the big move.** Mitigation: pure moves first (imports only), BaankNet's existing tests
unchanged as the proof, then the switch to the box in its own commit.
- **Old checkpoints and in-flight messages at deploy time.** BaankNet's checkpoint and message formats
don't change in phase 3; the box reads today's messages. Deploy with the queue drained if possible.
- **VM layout:** `run.py baanknet worker` keeps working (alias), `scrapers.yaml` keeps its format.
- **Rollback:** each phase is its own set of commits on the branch; the previous commit runs as before.
