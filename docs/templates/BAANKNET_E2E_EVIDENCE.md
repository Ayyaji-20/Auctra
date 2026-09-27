# BAANKNET E2E verification evidence

Fill this template when closing issue #20. Attach to the MR — **never** commit credentials or unredacted PII.

## Environment

| Field | Value |
|-------|-------|
| Date | |
| Operator | |
| Scraper repo commit | |
| API repo commit | |
| Contract manifest checksum | |
| API base URL | (staging only) |
| Run mode | DEVELOPMENT / TARGETED |

## Run identifiers

| Field | Value |
|-------|-------|
| `clientRunId` | |
| `crawlRunId` | |
| Batch IDs (ordered) | |
| Interruption page (if tested) | |
| Interruption last batch sequence (if tested) | |

## Count reconciliation

Paste output of reconcile check (batch/discovery totals vs `GET /runs/{crawlRunId}`):

```text
(paste format_reconcile_report output or manual table)
```

| Metric | Scraper | API | Match? |
|--------|---------|-----|--------|
| `submitted` / `receivedCount` | | | |
| `lastSequence` / `lastAcceptedSequence` | | | |
| `discovered` | | | |

## Tests executed

```text
(paste exact commands and pass/fail)
```

Example:

```powershell
pytest tests/ingestion/v1 -q
pytest tests/scrapers/sources/baank_net/test_recovery_integration.py -q
pytest -m integration tests/integration/test_live_ingestion.py -q
# Optional live crawl:
# $env:BAANKNET_E2E=1
# pytest tests/integration/test_baanknet_e2e.py -m integration -q
```

## Interrupted resume (if tested)

1. Interrupted at page: ___
2. Checkpoint file preserved: yes / no
3. Resume command: `py run.py baanknet run --resume {clientRunId}`
4. Batch replay `created=false`: yes / no
5. Final reconcile ok: yes / no

## Redaction check

- [ ] No scraper credentials in logs or attached artifacts
- [ ] No raw PII beyond what staging policy allows

## Known limitations acknowledged

- [ ] Tiered pacing / 3-API detail fetch deferred
- [ ] `propertyDocuments` schema unobserved
- [ ] Stale listing review only after API `COMPLETED` + `isComplete=true`
- [ ] Daemon scheduling requires API `/me` (document current status)

## Sign-off

| Role | Name | Date |
|------|------|------|
| Scraper operator | | |
| API operator (if joint run) | | |
