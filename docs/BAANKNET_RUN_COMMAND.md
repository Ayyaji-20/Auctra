# BAANKNET run-to-completion command

Operator reference for the scheduled one-shot crawl command (GitLab issue: scheduled run-to-completion).

## Command

```bash
python run.py baanknet run [--resume CLIENT_RUN_ID]
```

Backward-compatible alias: `python run.py baanknet --once [--resume CLIENT_RUN_ID]`

Long-lived production: `python run.py scrapers` (starts listener + daemon for each enabled source in `config/scrapers.yaml`).

Debug a single process: `python run.py baanknet daemon` or `python run.py baanknet listener` (`worker` is an alias).

## What it does

1. **Preflight** — validates settings and scope before any BaankNet HTTP request
2. **Policy check** (HTTP sink only) — `GET /api/v1/ingestion/me`; skips if `status != ACTIVE`, `nextRunAt` is null, or before `nextRunAt`
3. **Resume** — uses `--resume` when given; otherwise auto-resumes a fresh in-scope checkpoint (< 24h)
4. **Crawl** — `BaankNetScraper.scrape()` locally (enumerate then drain). Production uses daemon enqueue + listener drain.
5. **Exit** — documented exit code for schedulers

## Configuration

| Layer | Examples |
|-------|----------|
| App (`.env` / `Settings`) | `INGESTION_SINK`, `INGESTION_RUN_MODE`, `AUCTRA_API_BASE_URL`, credentials |
| Source (`BaankNetConfig`) | city/bank filters, `page_size`, `end_page`, `max_pages`, rate limit |

### Run modes

| `INGESTION_RUN_MODE` | Use case | Page caps |
|----------------------|----------|-----------|
| `DEVELOPMENT` | Local / POC | Allowed (`max_pages`, `end_page`) → `isComplete=false` |
| `TARGETED` | Production inventory under launch filters | **Not allowed** — preflight fails if capped |
| `INVENTORY` | Reserved for future full-site scope | — |

## Exit codes

| Code | When |
|------|------|
| `0` | Crawl completed and finalized |
| `1` | Scrape, transport, or batch handoff failure |
| `2` | Invalid configuration (missing credential, `TARGETED` + page cap, etc.) |
| `3` | Paused by runtime policy mid-crawl; checkpoint kept |
| `4` | Skipped — scraper disabled or not yet due |
| `130` | SIGINT/SIGTERM; checkpoint kept |

Schedulers should treat `0` and `4` as non-failure exits (success and intentional skip). Treat `1` and `2` as failures worth alerting.

## Example systemd timer unit

```ini
[Service]
Type=oneshot
WorkingDirectory=/opt/auctra-scrapers
EnvironmentFile=/opt/auctra-scrapers/.env
ExecStart=/opt/auctra-scrapers/.venv/bin/python run.py baanknet run
# Success=0, Skipped=4 — both OK for timer
SuccessExitStatus=0 4
```

## Signals

SIGINT and SIGTERM are handled at page boundaries: the current page finishes, checkpoint is saved, process exits `130`.

## Related docs

- [BAANKNET_RUNTIME_POLICY.md](BAANKNET_RUNTIME_POLICY.md) — `GET /me` schedule, disabled behavior, smoke tests
- [BAANKNET_SOURCE_CONTRACT.md](BAANKNET_SOURCE_CONTRACT.md) — discovery, `isComplete`, run states
- [INGESTION_CONTRACT_V1.md](INGESTION_CONTRACT_V1.md) — batch and run-complete wire format
