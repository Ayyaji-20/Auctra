# BAANKNET operations runbook

Operator guide for running, monitoring, recovering, and verifying BAANKNET ingestion (issue #20).

## 1. Prerequisites

| Requirement | Notes |
|-------------|-------|
| Python 3.9+ | Matches `pyproject.toml` `requires-python` |
| Virtualenv | `python -m venv .venv` + `pip install -r requirements.txt` |
| Contract pin | `manifest.pin.json` must match API deployment |
| Staging API | Fastify + Postgres with ingestion v1 endpoints |
| Scraper credential | From admin `POST /api/v1/scrapers` — **never commit** |

### Required environment variables (HTTP / production)

| Variable | Example | Purpose |
|----------|---------|---------|
| `INGESTION_SINK` | `http` | Send batches to API (`local` for offline dev) |
| `AUCTRA_API_BASE_URL` | `http://localhost:3000` | API base URL |
| `BAANK_NET_SCRAPER_CREDENTIAL` | `ak_<keyId>.<secret>` | Scraper auth |
| `INGESTION_RUN_MODE` | `TARGETED` or `DEVELOPMENT` | Run type (see §2) |

Optional: `INGESTION_BATCH_SIZE`, handoff retry settings — see [README](../README.md).

---

## 2. Supported launch scope

**Default launch filters:** Bengaluru (`cityId=3974`) + Union Bank of India (`bankId=11`).

| Run mode | Page caps | `isComplete` | Use case |
|----------|-----------|--------------|----------|
| `DEVELOPMENT` | Allowed (`max_pages`, `end_page`) | `false` | Local POC, E2E smoke |
| `TARGETED` | **Not allowed** | `true` when source exhausts scope | Production inventory under launch filters |
| `INVENTORY` | Reserved | — | Future full-site scope |

A **complete** run for stale-listing review requires `isComplete=true` **and** API run status `COMPLETED`. Partial or capped runs must not drive stale review.

See [BAANKNET_SOURCE_CONTRACT.md](BAANKNET_SOURCE_CONTRACT.md) for field mapping and open questions.

---

## 3. Execution modes

| Mode | Command | When |
|------|---------|------|
| **Supervisor** | `python run.py scrapers` | Production: start listener + daemon for each source enabled in `config/scrapers.yaml`; a crashing source stops only itself |
| **Listener** | `python run.py baanknet listener` (alias `worker`) | Debug: drain SQS only (one process per queue) |
| **Daemon** | `python run.py baanknet daemon` | Debug: poll API and enqueue discoveries |
| **Local one-shot** | `python run.py baanknet run` | Tests / local JSON sink (not production topology) |
| **One-shot (alias)** | `python run.py baanknet --once` | Same as `run` |
| **Local dev** | `INGESTION_SINK=local python run.py baanknet run` | No backend required |
| **Resume** | `python run.py baanknet run --resume {clientRunId}` | Resume a local one-shot after interrupt |

Exit codes: [BAANKNET_RUN_COMMAND.md](BAANKNET_RUN_COMMAND.md).

Runtime policy (`nextRunAt`, `status`): [BAANKNET_RUNTIME_POLICY.md](BAANKNET_RUNTIME_POLICY.md).

Code: `scrapers/sources/baank_net/` owns BaankNet's whole flow: `daemon.py` / `daemon_loop.py`, `listener/` (handler on the shared `run_consumer`), `checkpoint*.py`, `handoff/`, `work_queue/`, `run/`.

After a failed hand-off leaves recovery files behind, stop the listener and run `python -m tools.checkpoints reconcile --run-id <clientRunId> --source baanknet` (dry run), then add `--apply`.

---

## 4. Expected outputs

Prod HTTP sink writes only what resume and ops need. Listing bodies travel on SQS, not as extra files.

| Artifact | Path | When |
|----------|------|------|
| Checkpoint | `output/baank_net/checkpoints/{clientRunId}.json` | Always — resume cursor (`nextPage`, `discoveredCount`, `enumerationComplete`) |
| Processed markers | `output/baank_net/checkpoints/{clientRunId}.processed.json` | Worker skip list on resume |
| Batch envelopes | `output/baank_net/batches/{clientRunId}/batch-*.json` | Local JSON sink only |

SQS property messages include `{ schemaVersion, kind, clientRunId, propertyDetailId, discoveredOnPage, listing }`. Workers process from the message. The daemon also enqueues an `enumeration_complete` control message when discovery finishes. The API is the durable record of accepted properties.

### Log lines to watch

```text
Run started: clientRunId=... source=BAANKNET resumed=...
Runtime policy: status=ACTIVE nextRunAt=...
Page N: hits=... admitted=... duplicates=...
Batch durably accepted batchId=... seq=...
Checkpoint advanced after enumeration for run ... completed page N, next page N+1
Draining queued properties before page enumeration
Run finished exit=... clientRunId=... pages=... discovered=... submitted=...
```

---

## 5. Monitoring

### Scraper side

1. Note `clientRunId` from **Run started** log.
2. After finish, read discovery JSON and/or the **Run finished** log line.
3. On incomplete runs, read `checkpoint.nextPage` and `lastAcceptedBatchSequence`.
4. Worker resume uses `{clientRunId}.processed.json` to skip already-accepted properties.

### API side

```powershell
# Via IngestionService in Python, or HTTP:
# GET /api/v1/ingestion/runs/{crawlRunId}
```

Compare `lastAcceptedSequence` and `receivedCount` with discovery counts and batch logs.

### Reconciliation helper

```python
from scrapers.sources.baank_net.e2e_reconcile import (
    totals_from_batch_summary,
    reconcile_with_api,
    format_reconcile_report,
)
# scraper_totals = totals_from_batch_summary(scraper.last_batch_run)
# result = reconcile_with_api(scraper_totals, service.get_run(crawl_run_id))
# print(format_reconcile_report(result))
```

---

## 6. Troubleshooting

| Symptom | Likely cause | Action |
|---------|--------------|--------|
| Exit **4** | Disabled, `nextRunAt` null, or before `nextRunAt` | `GET /me`; PATCH scraper `nextRunAt` or wait |
| Exit **2** | Bad config / missing credential / TARGETED+caps | Fix `.env`; see preflight errors |
| Exit **3** | Policy pause mid-crawl | Checkpoint kept; resume when active |
| Exit **130** | Ctrl+C / SIGTERM | Resume with `--resume` or auto-resume (<24h) |
| Exit **1** | Scrape or handoff failure | Check logs / discovery `error` / handoff failure log |
| Handoff **401/403** | Bad or revoked credential | Rotate key in admin |
| SQS queue missing | LocalStack not started / AWS queue not created | `docker compose -f docker-compose.localstack.yml up -d` |
| Stuck properties after crash | Messages in-flight or not visible | Resume same `clientRunId`; drain runs at start |
| `isComplete=false` with DLQ | Permanent mapping/validation failures | Inspect `{queue}-dlq` messages |
| Count mismatch | Partial page before checkpoint | See §7; re-run reconcile |
| Duplicate log lines | Logger propagation | Cosmetic; ignore |

---

## 7. Recovery and safe replay

### Auto-resume

Daemon and `run` (without `--resume`) auto-resume the newest **active** in-scope checkpoint younger than **24 hours**.

### Explicit resume

```powershell
py run.py baanknet run --resume {clientRunId}
```

### Safe replay rules

- **Do not** call API `/fail` if you intend to resume the same `clientRunId`.
- Replay the same batch with the same `batchId` / idempotency key → API returns `created=false` (no duplicate records).
- After successful completion, checkpoint is **finalized** — do not resume that run id for new work.

Offline proof: `pytest tests/scrapers/sources/baank_net/test_recovery_integration.py -q`

See wiki: [Crawl Runs, Batches, Checkpoints and Recovery](https://gitlab.com/auctra/auctra-scrapers/-/wikis/Crawl-Runs-Batches-Checkpoints-and-Recovery).

---

## 8. Joint E2E verification procedure

Follow [Joint Ingestion Test Runbook §3](https://gitlab.com/auctra/auctra-scrapers/-/wikis/Joint-Ingestion-Test-Runbook) (interrupted bounded BAANKNET proof):

1. Record Bengaluru + Union Bank scope and `DEVELOPMENT` or `TARGETED` mode.
2. Run until at least one batch is durably accepted:
   ```powershell
   py run.py baanknet run
   ```
3. **Optional interrupt test:** Send Ctrl+C after first batch accepted, before next page checkpoint.
4. Restart — auto-resume or `--resume {clientRunId}`.
5. Replay uncertain batch with original idempotency key → verify `created=false`.
6. Finish run; reconcile scraper vs API counts.
7. Confirm partial/limited run does **not** qualify for stale-listing review.

Record evidence using [templates/BAANKNET_E2E_EVIDENCE.md](templates/BAANKNET_E2E_EVIDENCE.md).

---

## 9. Offline and controlled test commands

**Must pass before any live E2E:**

```powershell
pytest tests/ingestion/v1 -q
pytest tests/scrapers/sources/baank_net/test_recovery_integration.py -q
pytest tests/scrapers/sources/baank_net/test_e2e_reconcile.py -q
```

**Controlled API smoke** (staging credentials required):

```powershell
$env:AUCTRA_API_BASE_URL="http://localhost:3000"
$env:BAANK_NET_SCRAPER_CREDENTIAL="ak_..."
pytest -m integration tests/integration/test_live_ingestion.py -q
```

**Optional live BAANKNET + API E2E** (never in default CI):

```powershell
$env:BAANKNET_E2E="1"
pytest -m integration tests/integration/test_baanknet_e2e.py -q
```

---

## 10. Known limitations

| Limitation | Status |
|------------|--------|
| Tiered pacing (60s listing / 10–15s detail) | Deferred |
| Third API `GET /detail/property/{id}` for documents | Deferred |
| `propertyDocuments` schema | Unobserved in source |
| Legal docs / OCR | Out of scope (#19) |
| Stale listing review | Only after API `COMPLETED` + `isComplete=true` |
| Daemon exact schedule | Poll interval 300s; runs may start a few minutes after `nextRunAt` |

---

## 11. Run Inactivity Expiration & Cancellation Policy

### Inactivity vs. Freshness Distinction
- **Policy Definition**: A run is cancelled after **24 hours without meaningful progress**, NOT based on total run age.
- **Meaningful Progress**:
  - Discovery: successfully advancing to a new page and durably recording page enumeration/enqueue.
  - Processing: durably recording a new property outcome.
  - Heartbeats, SQS polling, retries, and checkpoint saves **do not** advance progress timestamps.
- **Long-Running Crawls**: A month-old run that continues to advance every few hours remains active and is never cancelled. A separate snapshot or max run age policy would be required if bounding total lifespan is desired.

### Timestamp Comparisons & State Invariants
- **Parsed UTC Datetimes**: All progress comparisons (`_parse_iso_utc`, `checkpoint_last_progress_at`) parse ISO strings into timezone-aware UTC `datetime` objects before comparing or merging. Raw string comparisons are avoided.
- **State Machine Invariants**:
  - `completed` runs stay completed forever; they cannot become cancelling, cancelled, or active.
  - `cancelled` runs stay cancelled forever; late arrivals or stale completion proposals cannot resurrect them.
  - `cancelling` runs cannot regress to `active`.
  - Stale successful-completion handoffs cannot overwrite an active cancellation.
- **Indefinite Tombstone Retention**: Cancellation checkpoint records are retained indefinitely to prevent delayed or redriven SQS messages from resurrecting closed runs.

---

## Related docs

- [BAANKNET_RUN_COMMAND.md](BAANKNET_RUN_COMMAND.md) — scheduler command
- [BAANKNET_RUNTIME_POLICY.md](BAANKNET_RUNTIME_POLICY.md) — `/me` scheduling
- [INGESTION_CONTRACT_V1.md](INGESTION_CONTRACT_V1.md) — wire contract

