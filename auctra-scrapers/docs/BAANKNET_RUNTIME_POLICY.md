# BAANKNET runtime policy (`GET /api/v1/ingestion/me`)

Operator reference for M5 daemon scheduling. This endpoint is **outside** the ingestion v1 contract manifest; the scraper parses it at runtime.

## Endpoint

```http
GET /api/v1/ingestion/me
Authorization: Bearer <scraper credential>
```

Poll interval is **scraper-owned** (`daemon_polling_interval_seconds`, default 300s). The API does not push schedule updates.

## Response fields (camelCase)

| Field | Type | Role |
|-------|------|------|
| `status` | string | `ACTIVE` — may crawl when due; `DISABLED` — wait (daemon keeps polling `/me`) |
| `nextRunAt` | ISO 8601 UTC or `null` | Earliest crawl start; `null` = no run scheduled (poll and wait) |
| `scheduleIntervalSeconds` | int | After a **complete** crawl (`isComplete: true` on run-complete), API sets `nextRunAt = endedAt + interval` |
| `scraperId` | string | Correlation / logging |
| `sourceId` | string | Correlation / logging |
| `permissions` | string[] | e.g. `ingestion:read`, `ingestion:write` |

Example:

```json
{
  "status": "ACTIVE",
  "nextRunAt": "2026-09-05T15:30:00.000Z",
  "scheduleIntervalSeconds": 86400,
  "scraperId": "...",
  "sourceId": "...",
  "permissions": ["ingestion:read", "ingestion:write"]
}
```

## When the scraper crawls

Crawl when **`status === ACTIVE`**, **`nextRunAt` is set**, and **`now >= nextRunAt`** (UTC). If **`nextRunAt === null`**, do not crawl — keep polling until the API sets a schedule.

Implemented in `ScraperRuntimeConfig.is_run_time()` and used by:

- **Daemon** — `py run.py baanknet` / `daemon` (poll loop)
- **One-shot** — `py run.py baanknet run` (skip exit `4` if not due or disabled)

## Disabled scraper behavior

| Route | DISABLED scraper |
|-------|------------------|
| `GET /me` | **200** — daemon keeps polling to detect re-enable |
| `POST /runs`, `/batches`, run-complete, etc. | **403** `SCRAPER_DISABLED` |

Mid-crawl: if `/me` later returns `DISABLED`, the current page finishes, checkpoint is saved, crawl pauses (exit `3` on one-shot; daemon returns to wait loop).

If `/me` is unreachable mid-crawl, the scraper **continues** (checkpoint already durable); policy is re-checked on the next page.

## Schedule advance (API side)

On `POST /runs/{id}/complete`:

- `isComplete: true` → API sets `nextRunAt = endedAt + scheduleIntervalSeconds`
- `isComplete: false` → `nextRunAt` unchanged (partial / capped run)
- Idempotent replay of the same complete body does **not** advance schedule again

Send `isComplete: false` for `DEVELOPMENT` runs with page caps.

## Configuration

| Setting | Default | Owner |
|---------|---------|-------|
| `AUCTRA_API_BASE_URL` | — | App |
| `BAANK_NET_SCRAPER_CREDENTIAL` | — | App |
| `daemon_polling_interval_seconds` | `300` | Scraper |
| `daemon_checkpoint_max_age_hours` | `24` | Scraper |
| `scheduleIntervalSeconds` | `86400` | API (per scraper) |

Admin may PATCH `/api/v1/scrapers/{id}` to set `nextRunAt` or `scheduleIntervalSeconds` (ops only; not required for daemon).

## Smoke test

```powershell
# .env: AUCTRA_API_BASE_URL, BAANK_NET_SCRAPER_CREDENTIAL
pytest tests/integration/test_live_ingestion.py::test_credential_is_accepted -m integration
pytest tests/integration/test_live_ingestion.py::test_me_parses_as_runtime_policy -m integration
```

## Related docs

- [BAANKNET_RUN_COMMAND.md](BAANKNET_RUN_COMMAND.md) — one-shot command and exit codes
- [INGESTION_CONTRACT_V1.md](INGESTION_CONTRACT_V1.md) — batch/run lifecycle (separate from `/me`)
