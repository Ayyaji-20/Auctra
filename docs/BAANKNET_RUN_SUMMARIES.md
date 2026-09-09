# BAANKNET crawl-run summaries

Operator reference for structured run summaries (issue #18).

## Output file

Each run writes one canonical summary file:

```text
output/baank_net/runs/{clientRunId}/crawl-run-summary.json
```

- **Start** — written when the crawl opens (`phase: "started"`, correlation fields only)
- **Finish** — same file overwritten when the run settles (`phase: "finished"`, full counters)

Existing `discoveries/` (listingRefs index) and local-sink `batches/` outputs are unchanged.

## What is reported

| Field | Meaning |
|-------|---------|
| `clientRunId` | Stable run identifier (same at start and finish) |
| `crawlRunId` | Server run id when using HTTP sink |
| `visitedDiscoveryStates` | Page numbers visited |
| `counters.discovered` | Unique listings admitted |
| `counters.duplicated` | Duplicate hits skipped within the run |
| `counters.normalized` | Records mapped to submission shape |
| `counters.rejectedParsing` | Mapping issues recorded (`mappingErrors`) |
| `counters.rejectedValidation` | Records rejected locally before batching |
| `counters.submitted` | Records durably accepted in batches |
| `counters.batchCount` / `lastSequence` | Batch handoff totals |
| `metrics.handoffRetryCount` | Batch retry attempts |
| `failure.category` | `none`, `source`, `parsing`, `validation`, or `backend` |
| `checkpoint` | Last safe resume point when the run did not finalize |

## Human-readable logs

At run start:

```text
Run started: run start clientRunId=... source=BAANKNET resumed=false
```

At run finish:

```text
Run summary: run clientRunId=... phase=finished pages=1 discovered=25 submitted=25 ...
```

Failed runs include `failure=backend|source|parsing|validation` so operators can triage without reading every page log.

## Security

Summary serialization runs all string values through `redact_secrets` — scraper credentials and bearer tokens never appear in JSON or log lines.

## Related docs

- [BAANKNET_RUN_COMMAND.md](BAANKNET_RUN_COMMAND.md) — scheduled run command
- [BAANKNET_SOURCE_CONTRACT.md](BAANKNET_SOURCE_CONTRACT.md) — discovery and batch contract
