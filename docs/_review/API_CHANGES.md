# auctra-api changes for the scraper refactor and C1

API checked at `refactored-branch` @ `9298829`. Research only; nothing changed in the API.

**Contract impact.** The scraper pin covers the manifest checksum, which is computed from the fixtures
only, plus a checksum for each schema. Error codes outside `error-codes.json` (`envelope` and `record`
codes) aren't part of the pinned files. So none of the items below change the pin unless a row says so.

| # | Item | Required? | Contract / pin | Migration | Effort |
|---|---|---|---|---|---|
| 1 | Schedule only advances on a complete run with `isComplete=true` | **Required** | no | no | S |
| 2 | Local C1 queue + DLQ in `setup-localstack.sh` | **Required** (local/staging) | no | no | XS |
| 3 | C1 registration: source, scraper, credential, schedule (data only, via the existing endpoints) | **Required** | no | no | XS |
| 4 | Resubmitting a record already accepted inflates `receivedCount`, which breaks the completion count check | **Required (scraper side)**; API change optional | no | no | S (scraper) |
| 5 | Idempotency 409s are non-retryable even when a retry would succeed | Recommended | behaviour only (new error code) | no | S |
| 6 | `isComplete=true` with 0 discovered can mark a whole scoped source stale | Recommended | no | no | XS |
| 7 | Run-start replay always says `status: "STARTED"`, even for a finished run | No API change (scraper calls `GET /runs/:id`) | — | — | — |
| 8 | NOTICE documents and regional area units end to end | Already supported; small optional fixes | no | no | XS |
| 9 | One-record batches (about 1,400 per C1 run), rate limits | No change needed | — | — | — |

---

## 1. Schedule doesn't advance after a failed or partial run (required)

**Today:**
- `crawlRunClose.service.ts:107-111`: `afterClose` calls `advanceScraperSchedule` **only when
  `request.isComplete` is true**.
- `failCrawlRun` never advances the schedule.
- `nextRunAt` therefore stays in the past after:
  - a failed run;
  - **any completed run with `isComplete=false`**: a DEVELOPMENT run, a capped run, or a C1 run whose
    state gap is over tolerance;
  - a BaankNet run downgraded to "limited".
- The daemon polls every 5 min (`DAEMON_POLLING_INTERVAL_SECONDS=300`), sees the run is due, and starts
  again straight away.
  - For C1 (10–11 h per run, and often `isComplete=false` until the no-state gap is understood), that
    means **crawling non-stop**.
  - It also re-downloads about 1,400 detail pages and NIT zips each time.

**Options:**

| | How | Trade-off |
|---|---|---|
| A (recommended) | API advances `nextRunAt` on **every close**:<br>• completed (complete or partial): `endedAt + scheduleIntervalSeconds`<br>• failed: `endedAt + min(scheduleIntervalSeconds, failureRetrySeconds)`, with a new scraper column `failure_retry_seconds` (default 3600) | One place, every source gets it. Partial runs wait a full interval: acceptable, since the next run picks everything up anyway. Needs a migration for the new column, or use a constant first |
| B | API advances on any completed close (not only `isComplete`); failures stay as today; scraper adds its own backoff after a failed run (plan decision 1) | No migration. Backoff logic lives in each source's daemon, which fits "each source owns its flow" but repeats code |
| C | Scraper-only backoff for both failed and partial runs | No API change, but every source must implement it, and the API's `nextRunAt` stays misleading in the admin UI |

**Proposal: A without the column at first.**
- Advance on every completed close.
- On fail, advance by `min(interval, 1 h)` using a constant in `src/lib`.
- Files: `crawlRunClose.service.ts:107-111` (drop the `isComplete` condition), the `failCrawlRun` spec
  (add `afterClose: advanceScraperSchedule(..., retryDelay)`), and `advanceScraperSchedule` (take a
  delay).
- Tests: in `test/` integration for close, add cases for "partial complete advances", "fail advances
  by retry delay" and "complete advances by interval".
- Risk: the admin UI shows `nextRunAt` (read-only), and the change is visible there, which is intended.
  No effect on the public site.
- The comment "Only a complete crawl moves the schedule forward" is removed with the condition.

## 2. C1 queue in LocalStack (required for local and staging)

`scripts/setup-localstack.sh:51` creates only `auctra-baanknet-properties`, with a DLQ and
`maxReceiveCount=5`. Add `create_queue_with_dlq "auctra-c1-bankeauction-properties"`.

- `VisibilityTimeout` is 120 s here and the box heartbeats, so that's fine. The C1 part asks for 300 s:
  either is OK, so keep the script's default.
- Staging and production queues are created in AWS by hand. Add both names to `docs/DEPLOY_RUNBOOK.md`
  when C1 goes live.

## 3. C1 registration (required, data only, through the API endpoints)

Nothing in `src/` is specific to a source: there's no BAANKNET string, allowlist or record-key prefix
check. Verified:
- `grep -rn BAANKNET src` finds nothing;
- `recordKey` is only a string of at most 160 characters;
- S3 keys use the lower-cased source code.

So the record key `C1BANKEAUCTION:<event no>` with source code `C1_BANKEAUCTION` is accepted. No
script: register through the existing endpoints, signed in as an operator whose groups have
`SourceManage` and `ScraperManage` (the Super Admin has both). Every request needs
`Authorization: Bearer <operator access token>` from `POST /api/v1/auth/login`.

**1. Create the source**

```http
POST /api/v1/sources
Content-Type: application/json

{
  "name": "C1 Bankeauction",
  "baseUrl": "https://www.bankeauctions.com",
  "description": "BankEAuctions (C1 India) live auctions"
}
```

`201` → `data.id` (source id) and `data.code` = `C1_BANKEAUCTION`. The code is derived from `name`
(`deriveCodeFromName`), so the name must stay exactly as written. `baseUrl` must be HTTPS.

**2. Register the scraper (issues the credential, shown once)**

```http
POST /api/v1/scrapers
Content-Type: application/json

{
  "sourceId": "<data.id from step 1>",
  "name": "c1_bankeauction",
  "description": "C1 daemon + listener",
  "contractVersion": "1.0"
}
```

`201` → `data.id` (scraper id), `data.version` (1), and `data.credential.keyId` + `data.credential.secret`.
Store it in the scraper host's `.env` as:

```
C1_BANKEAUCTION_SCRAPER_CREDENTIAL=<keyId>.<secret>
```

The secret is never shown again. If it's lost, register a new scraper or rotate the credential.

**3. Set the schedule (first run due now, then daily)**

```http
PATCH /api/v1/scrapers/<scraper id>
Content-Type: application/json

{
  "version": 1,
  "nextRunAt": "2026-11-08T00:00:00.000Z",
  "scheduleIntervalSeconds": 86400
}
```

`version` is the scraper's current `version` (optimistic locking). `nextRunAt` must be an ISO UTC
timestamp; set it to now (or a past time) for the first run to be due at the daemon's next poll. With
item 1 built, the API moves `nextRunAt` forward on every close.

**Check:** `GET /api/v1/scrapers/<scraper id>` shows `status: ACTIVE`, `nextRunAt` and one ACTIVE
credential. The scraper itself can then call `GET /api/v1/ingestion/me` with its credential to see its
runtime config.

Do the same three calls on staging first, then production.

## 4. A resubmitted record breaks the completion counts (required, scraper side)

**Today:**
- `persistBatch` increments `receivedCount` by the batch's `recordCount` (`batch.service.ts:234-238`).
- Completion requires both of these:
  - `submittedRecordCount == run.receivedCount` (`crawlRunLifecycle.ts:172`);
  - when `isComplete`, `discoveredCount == submitted + locallyRejected` (`crawlRunLifecycle.ts:152-162`).

**The failure:** if a listener crashes after its batch was accepted but before it deleted the SQS
message, the redelivered message gets a **new** batch with the same record.
- Duplicate checks are per batch only (`@@unique([batchId, recordKey])`, `contracts/v1/batch.ts:95`).
- So `receivedCount` counts the record twice, and a later `complete` with `isComplete=true` fails
  `RUN_COVERAGE_MISMATCH`.
- The extra candidate itself is harmless: observation resolution makes it `EXISTING_UNCHANGED` or
  attaches it to the open review case.

**Required (scraper):** every listener must check its outcome store before submitting. "Item already
accepted in this run → `Done` without resubmitting." BaankNet's processed store already does this. The
C1 plan's own outcome file must do the same: write the outcome **before** deleting the message, and
check it first on every delivery.

**Optional (API):** count distinct `recordKey` per run for the coverage check. That needs a query over
the run's candidates and changes the semantics, so it's not recommended now.

## 5. Idempotency conflicts that should be retryable (recommended)

`ConflictError` is always `retryable=false` (`http/errors.ts:56-59`). Re-reading the code gives three
cases:

| Where | Code today | When it happens | Proposed |
|---|---|---|---|
| `waitForConcurrentRequest` (`idempotencyRecord.service.ts:150`), `recoverConcurrentStart` (`crawlRunStart.service.ts:202`) | `IDEMPOTENCY_KEY_REUSED` | an identical request is still running after about 4 s of polling | new code **`IDEMPOTENCY_REQUEST_IN_PROGRESS`**, 409, `retryable: true`, `Retry-After: 5` |
| `beginInProgressIdempotency` (`:229`) | `IDEMPOTENCY_ALREADY_COMPLETED` | two identical asset `complete` calls overlap: the second's insert waits on the first and then finds it COMPLETED (`ingestionAssetUpload.service.ts:465`) | answer the stored replay (200) instead of erroring: callers catch it and call `findCompletedReplay`. Or mark it retryable, so the retry hits `checkIdempotencyKey` and replays |
| `:236`, `:249`, `completeClaimedIdempotency` | `CONCURRENT_WRITE_CONFLICT` | lock takeover race | `retryable: true` |

**What this fixes, and how much it matters:**
- `IDEMPOTENCY_KEY_REUSED` should mean only "same key, different body", which is a real client bug and
  stays permanent.
- Batch and close are mostly safe already. Both lock the run row (`lockCrawlRunMutation`), so an
  overlapping identical retry waits, then finds the stored batch or the terminal run and replays it.
- The real exposure is asset `complete`/`mint` and the narrow 4-second window. **Lower risk than first
  reported in the review (bug 3).**

**Scraper treatment:**
- `IDEMPOTENCY_REQUEST_IN_PROGRESS` and `CONCURRENT_WRITE_CONFLICT`: retry after `Retry-After`.
- `IDEMPOTENCY_KEY_REUSED`: permanent, as today.
- `IDEMPOTENCY_ALREADY_COMPLETED`: retry once, which then gets the replay.
- Remove `UNAUTHORIZED` and `INVALID_REQUEST_BODY` from `_PERMANENT_ENVELOPE_CODES`; the API never
  sends them.

**Implementation details:**
- Files: `idempotencyRecord.service.ts`, `crawlRunStart.service.ts:200-203`, and
  `http/errors.ts` (`ConflictError` optional `retryable`).
- Document the new code in `docs/INGESTION_CONTRACT_V1.md` (both repos).
- Tests: unit tests for each helper; one integration test with two overlapping asset completes.
- No pin change: the code isn't in `error-codes.json`.

## 6. `isComplete=true` with zero discovered (recommended)

**Today:** `assertCompleteCoverageReconciles` lets `0 == 0 + 0` through. If the run is INVENTORY with a
city or bank scope (`shouldEvaluateStaleOnComplete`, `crawlRunLifecycle.ts:141-150`), **every** listing
in that scope is marked stale. A site outage that returns empty pages would do exactly that.

**Proposal:**
- In `shouldEvaluateStaleOnComplete`, return false when `discoveredCount === 0`, and log a warning.
- Don't reject the close: an empty scope can be real, and the scraper side also reports it as
  incomplete (plan phase 5).
- Files: `crawlRunLifecycle.ts:141`. One unit test.
- No contract change.

## 7. Run-start replay of a finished run (no API change)

- `run-start.response.json` has `status: {"const": "STARTED"}`, and the replay paths
  (`crawlRunStart.service.ts:57-84`) return the stored or rebuilt start response. A replay therefore
  can't tell the scraper the run is already COMPLETED or FAILED.
- Changing that would change a pinned schema, so a pin bump would be needed.
- **Use `GET /api/v1/ingestion/runs/:crawlRunId` instead** (`routes/ingestion/index.ts:155`). It returns
  the real status, and the scraper already has `get_run`.
- The daemon calls it after every start or resume that returns 200, and refuses to enumerate a
  terminal run. That is the plan's phase 5 fix, scraper side.

## 8. NOTICE documents and regional area units (already supported)

**`documentType`:**
- It's a free string, 1–100 characters (`document-metadata.json`, `contracts/v1/document.ts:56`), so
  `NOTICE` is accepted.
- **Small mismatch:** the DB column is `VARCHAR(80)` (`prisma/schema.prisma:1023`). A type of 81–100
  characters would pass the contract and then fail when the approval writes the document.
- Optional fix: contract max 80, which changes `document-metadata.json` and so the pin. Not needed for
  C1, whose types are short.

**Regional units:**
- Contract enum, Prisma enum and migration `20261021120000`, admin reference labels
  (`referenceData.service.ts`), and matching (`normalize.ts` leaves them out of size comparison) are
  all merged in `557226c`.
- The public API returns `{value, unit}` as raw codes (`publicPropertyQuery.service.ts:88-96`), so the
  public site will show `GUNTHA` unless it maps labels. That's an optional change in the public-site
  repo.
- The ES index has no area filter, so no mapping change is needed.

**Admin UI:** `c1-changes` (`c9913ab`) only adds the units to a test-only fallback list. Optional.

## 9. Batch volume and rate limits (no change)

- Sequence must be `lastSequence + 1`, enforced under the run lock (`batch.service.ts:101-110`,
  `:198-207`). One-record batches give about 1,400 batches per C1 run, spread over 10 h at 10 s
  pacing. The per-batch cost is one transaction plus observations, which is fine.
- Limits: `maxBatchRecords` is 100, the body limit is 1 MiB (`manifest.json`).
- There's no ingestion rate limit. Only failed authentications are limited per IP and key
  (`http/guards.ts:31-65`).
- Minor: every successful scraper request calls `clearAuthFailures`, one DB write per request. That's
  acceptable at this volume. Optional: clear only when a failure counter exists.

---

## Suggested API commit order

1. `fix(ingestion): advance scraper schedule on every close` (item 1)
2. `chore(localstack): add C1 BankEAuctions queue` (item 2)
4. `fix(ingestion): retryable idempotency in-progress conflicts` (item 5)
5. `fix(ingestion): skip stale evaluation for empty complete runs` (item 6)

None of them touch `contracts/ingestion/v1/*`, so the scraper pin stays at `dafc6986…` with the
current schema checksums. Each needs `npm run typecheck` plus its integration test. Per
`test-runs-share-db`, never run two vitest runs at once.


---

## Built (uncommitted, auctra-api `refactored-branch`)

Built on 2026-11-08 on top of `9298829`; left uncommitted for review. Item 3 needs no code (section 3).
Item 4 is scraper-side. Items 7–9 need no API change. **No file under `contracts/ingestion/v1/`
changed**, so the scraper pin stays at `dafc6986…`.

| Item | Files | Behaviour |
|---|---|---|
| 1 Schedule advances on every close | `src/lib/crawlSchedule.ts` (new: `FAILED_RUN_RETRY_SECONDS = 3600`, `failedRunRetrySeconds`), `src/modules/ingestion/crawlRunClose.service.ts` | complete (full or partial) → `endedAt + interval`; fail → `endedAt + min(interval, 1 h)`; replays don't double-advance |
| 2 C1 queue in LocalStack | `scripts/setup-localstack.sh` | creates `auctra-c1-bankeauction-properties` + `-dlq`, redrive `maxReceiveCount=5` |
| 5 Retryable idempotency conflicts | `src/http/errors.ts` (`ConflictError` optional `retryable`, `identicalRequestInProgressError()`), `src/modules/ingestion/idempotencyRecord.service.ts`, `src/modules/ingestion/crawlRunStart.service.ts` | identical request still running → `409 IDEMPOTENCY_REQUEST_IN_PROGRESS`, `retryable: true` (was `IDEMPOTENCY_KEY_REUSED` / `CONCURRENT_WRITE_CONFLICT`); `CONCURRENT_WRITE_CONFLICT` and `IDEMPOTENCY_ALREADY_COMPLETED` now `retryable: true` (a retry gets the stored replay); `IDEMPOTENCY_KEY_REUSED` (different body) stays permanent |
| 6 Empty complete run | `src/modules/ingestion/crawlRunLifecycle.ts`, `src/modules/catalogue/completeRunStaleEvaluation.service.ts`, `crawlRunClose.service.ts` (warning log) | `isComplete=true` with `discoveredCount = 0` closes normally but skips stale evaluation |

Not done: `IDEMPOTENCY_ALREADY_COMPLETED` still answers 409 instead of replaying in place. Marking it
retryable gives the same result (the retry hits `checkIdempotencyKey` and replays) with no change to
the asset-complete flow. No `Retry-After` header was added; the scraper uses its own backoff.

**Tests:**
- `test/http/scraperSchedule.test.ts`: "does not advance when isComplete is false" replaced by
  "advances by the interval when a crawl completes partially"; new "advances by the retry delay when a
  crawl fails" and "uses the interval as retry delay when it is shorter than an hour".
- `test/integration/idempotencyOwnership.regression.test.ts`: codes and `retryable` flags updated; new
  "reports a still-running identical request as retryable".
- `test/http/ingestionRuns.test.ts`: concurrent-start test accepts `IDEMPOTENCY_REQUEST_IN_PROGRESS`.
- `test/unit/catalogue/completeRunStaleEvaluation.test.ts`: new "skips stale evaluation when a complete
  run discovered nothing".
- Results: `npm run typecheck` ok; `npm run lint` ok; full `npx vitest run` **156 files, 1,350 tests
  passed**.

**Scraper follow-ups** (in the scraper plan, not API):
- treat `IDEMPOTENCY_REQUEST_IN_PROGRESS`, `CONCURRENT_WRITE_CONFLICT`, `IDEMPOTENCY_ALREADY_COMPLETED`
  as retryable;
- keep `IDEMPOTENCY_KEY_REUSED` permanent;
- drop `UNAUTHORIZED` / `INVALID_REQUEST_BODY` from `_PERMANENT_ENVELOPE_CODES`.

**Suggested commit split:**
1. `fix(ingestion): advance scraper schedule on every close` (item 1 + `scraperSchedule.test.ts`)
2. `chore(localstack): add C1 BankEAuctions queue` (item 2)
3. `fix(ingestion): retryable idempotency in-progress conflicts` (item 5 + its tests)
4. `fix(ingestion): skip stale evaluation for empty complete runs` (item 6 + unit test)

**Deploy note:** with item 1, the admin UI's `nextRunAt` now moves after partial and failed runs too
(intended). Add the C1 queue names to `docs/DEPLOY_RUNBOOK.md` when C1 goes live.
