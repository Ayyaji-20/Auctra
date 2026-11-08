# C1 Bankeauctions: operations runbook

C1 runs as its own **daemon** and **listener** on its own SQS queue, independent of BaankNet. It is
off by default (`c1bankeauction: false` in `config/scrapers.yaml`). Code:
`scrapers/sources/c1_bankeauction/`. Adding sources in general: [ADDING_A_SOURCE.md](ADDING_A_SOURCE.md).

## 1. Setup

| Item | Value |
|---|---|
| API | `AUCTRA_API_BASE_URL` |
| Credential | `C1_BANKEAUCTION_SCRAPER_CREDENTIAL=<keyId>.<secret>` (from `POST /api/v1/scrapers`, shown once) |
| Sink | `INGESTION_SINK=http` (the daemon and listener refuse anything else) |
| Queue | `auctra-c1-bankeauction-properties` (override: `C1_BANKEAUCTION_SQS_QUEUE_NAME`) |
| DLQ | `<queue>-dlq`, redrive `maxReceiveCount=5` |
| AWS | `AWS_REGION`, `AWS_ENDPOINT_URL` (LocalStack: `http://localhost:4566`), keys |
| Pacing | 60 s per list page (daemon), 10 s per detail page and NIT zip (listener) |
| API registration | source `C1 Bankeauction` (code `C1_BANKEAUCTION`), scraper `c1_bankeauction`, schedule. Calls: [ADDING_A_SOURCE.md §7](ADDING_A_SOURCE.md#7-queue-api-registration-local-run) |

Locally, `auctra-api/scripts/setup-localstack.sh` creates the C1 queue and DLQ.

A missing credential, URL or queue makes the daemon/listener exit with **2** (config failure); the
supervisor does not restart a source that exits with 2.

## 2. Commands

| Command | What it does |
|---|---|
| `python run.py c1bankeauction run --limit 10` | One-shot in one process. Local JSON by default (`output/c1_bankeauction/batches/<clientRunId>/`, `run-summary.json`, `skipped.json`); with `INGESTION_SINK=http` it starts a run, uploads NIT PDFs, sends records and completes the run. `--limit` = DEVELOPMENT cap, reported incomplete |
| `python run.py c1bankeauction daemon` | Waits for the API schedule, starts or resumes the run, walks state → price split → offset, queues every auction, then sends `discovery_finished` |
| `python run.py c1bankeauction listener` | Processes the queue (alias: `worker`), completes the run |
| `python run.py scrapers` | Starts listener + daemon for every enabled source |

**Turn on:** set `c1bankeauction: true` in `config/scrapers.yaml`, restart the supervisor
([SCRAPER_RESTART.md](SCRAPER_RESTART.md)). **Turn off:** set it to `false` and restart. BaankNet is not
affected either way. Queue and checkpoint keep an open run; turning C1 back on resumes it.

## 3. Files

| Path | Written by | Contents |
|---|---|---|
| `output/c1_bankeauction/checkpoints/<clientRunId>.json` | daemon | run status, crawl run id, cursor `{state, leafIndex, offset}`, per-state progress, ledger of event numbers (sent / unsent) |
| `output/c1_bankeauction/listener/<clientRunId>.json` | listener | outcome per event (`SUBMITTED` / `SKIPPED` / `FAILED` + reason), pending batch journal, last sequence, `discovery_finished` counts |
| `output/c1_bankeauction/listener/.listener.lock` | listener | one listener per host |

The daemon never reads the listener's file and vice versa, so they can run on different hosts. Run
only **one** listener for C1 (batches must be sent in sequence).

## 4. How a run flows

1. Daemon: API says due → resume the open run, or `POST /runs` (never a second run while one is
   open, never re-crawl a run the API already closed).
2. Daemon: each list page → add new event numbers to the ledger → send them → mark sent → save.
3. Daemon: all states done → `discovery_finished` with `discoveredCount` and `discoveryComplete`.
4. Listener, per auction: detail page → map (or skip with a reason) → NIT zip → unzip → upload PDFs
   as `NOTICE` → one record per batch → outcome saved → message deleted.
5. Listener: every event has an outcome → `complete_run`. `isComplete` = discovery complete, no
   `FAILED`, not DEVELOPMENT. The API then moves `nextRunAt` forward.

Address, area and other field mapping are kept exactly as the scraper reads them today (the
description is sent as is); improving them is out of scope for now.

## 5. Problems and what to do

| Symptom (log / state) | Meaning | Action |
|---|---|---|
| `Skipped event … auction gone: detail page 404` / `blank detail page` | Auction closed between listing and detail | None; counted as skipped |
| `Skipped event … contract: …` | Record failed contract validation | Check the mapping for that event; counted as skipped |
| Listener pauses with retries on detail pages, 403/429 | Site blocking or rate limiting | Wait; the listener backs off and pauses. If it persists, raise pacing in `C1Config` |
| Listener retries with "format" errors | Site layout changed | Fix parsing (`detail.py` / `listing.py`); messages stay queued meanwhile (14-day retention) |
| NIT warnings, record sent without notice | NIT download failed 5 times or permanently | None; the listing hash doesn't change because of it |
| Messages in the DLQ (`POISON`, `API_REJECTED`) | Unreadable message or API rejected a record permanently | Read the envelope (`reason`, `errorCode`, `originalMessage`); fix and re-send if needed |
| Run completed with `isComplete=false`, problems mention "no-state gap" | State totals were short of the live total beyond tolerance (max(5, 1%)) | Expected until the state check below is done; stale marking doesn't apply to C1 today |
| Run completed `isComplete=false` with `missing>0` after 6 h | Listener got `discovery_finished` but some events never arrived (expired/deleted messages) | Check the DLQ and queue; next run picks everything up |
| Daemon fails the run: older than 36 h, or 3 listing-format failures | Run stuck or site format broken | Check logs; the API schedules the next attempt (`min(interval, 1 h)` after a failure) |
| `Another C1 listener is already running on this host` (exit 2) | Second listener started | Stop the extra process |
| Daemon idle, run open, no messages moving | Listener off | Start the listener (`run.py c1bankeauction listener` or enable the source) |

## 6. Staging rollout

1. Create queue + DLQ, register source / scraper / schedule on the staging API, set the credential.
2. `INGESTION_SINK=http INGESTION_RUN_MODE=DEVELOPMENT python run.py c1bankeauction run --limit 20`
   → check records and NIT documents in the admin UI.
3. **One-off state check:** crawl once without the state filter (price split only) and once by state,
   back to back, and compare event numbers. All found by state → keep the tolerance rule. Events with
   no state → add a "no state" sweep before production.
4. Full run with daemon + listener via `python run.py scrapers` (BaankNet on too). Kill and restart
   each C1 process mid-run once; confirm it resumes and BaankNet is unaffected. Record evidence
   ([templates/BAANKNET_E2E_EVIDENCE.md](templates/BAANKNET_E2E_EVIDENCE.md) as a model).
5. Production: same registration, then `c1bankeauction: true`.
