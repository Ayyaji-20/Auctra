# Ingestion contract v1 (scraper side)

- **Issue:** #12
- **Contract version:** `1.0`
- **Manifest pin:** [contracts/ingestion/v1/manifest.pin.json](../contracts/ingestion/v1/manifest.pin.json) (checksum from API #7)
- **Wiki:** [Backend Ingestion Contract](https://gitlab.com/auctra/auctra-scrapers/-/wikis/Backend-Ingestion-Contract), [Crawl Runs, Batches, Checkpoints and Recovery](https://gitlab.com/auctra/auctra-scrapers/-/wikis/Crawl-Runs-Batches-Checkpoints-and-Recovery)

This document freezes the scraper↔API contract before durable HTTP submission. If it disagrees with the API contract, stop and resolve the discrepancy before merge.

### Frozen vs proposed

Two kinds of content appear below. They carry different weight in review:

- **Frozen** — payload shapes, field names, types, enums, and limits. Validated offline against the API-owned JSON Schemas pinned in [manifest.pin.json](../contracts/ingestion/v1/manifest.pin.json) by `tests/ingestion/v1/`. Changing them breaks the pin.
- **Proposed** *(marked inline)* — endpoint paths, run status values other than `STARTED`, and scraper-owned `/fail` error codes. Ingestion HTTP routes are not implemented in `auctra-api` yet; API #7 froze schemas and fixtures only. These are what this document asks the API owner to confirm.

---



## 1. Crawl-run lifecycle (local states)

Local process labels only. They are **not** sent in batch/record payloads.


| State       | Meaning                                      | Allowed next                     |
| ----------- | -------------------------------------------- | -------------------------------- |
| `CREATED`   | Config validated; run ready                  | `RUNNING`, `FAILED`              |
| `RUNNING`   | Discovery or batch handoff active            | `SUCCEEDED`, `FAILED`, `ABORTED` |
| `SUCCEEDED` | Scope finished; all batches durably accepted | Terminal                         |
| `FAILED`    | Permanent error or retries exhausted         | New run or resume                |
| `ABORTED`   | Safe stop (operator/signal)                  | Resume or new run                |


A page-limited development run is not a full inventory success; its summary must say it was limited (`isComplete: false`).

Local `FAILED` is a process lifecycle state. It is **not** the same as the `failed` run *result* in
[BAANKNET_SOURCE_CONTRACT.md](BAANKNET_SOURCE_CONTRACT.md) §5, which describes discovery
completeness. A run can be locally `SUCCEEDED` and still report a non-`complete` discovery result.

### Local ↔ API mapping *(API column proposed)*


| Local                            | API                          | Rule                                |
| -------------------------------- | ---------------------------- | ----------------------------------- |
| `CREATED`                        | no run / `STARTED`           | Preparing                           |
| `RUNNING` (no batch yet)         | `STARTED`                    | Run exists                          |
| `RUNNING` (after accepted batch) | `RECEIVING`                  | ≥1 batch stored                     |
| `SUCCEEDED`                      | `COMPLETED`                  | Inspect `isComplete` separately     |
| `FAILED`                         | `FAILED`                     | After terminal `/fail`              |
| `ABORTED` (will resume)          | stay `STARTED` / `RECEIVING` | Do not call `/fail`                 |
| `ABORTED` (abandoned)            | `FAILED`                     | Call `/fail` with `SCRAPER_ABORTED` |


API status is returned by the server. Progress is expressed by which endpoint is called, not by stuffing local state into JSON bodies.

Only `STARTED` is frozen today — `run-start.response.json` pins `status` to that constant. `RECEIVING`, `COMPLETED`, and `FAILED` are proposed and need the API owner's confirmation.

### Run mode (`mode`) — frozen

`mode` is a **required** field on run start. It tells the API what kind of crawl this run is
**before** any records are submitted — so a capped POC run can never be mistaken for a full inventory.

It is frozen to exactly three values in `run-start.request.json`:

| Wire `mode` | Meaning | BAANKNET equivalent ([source contract](BAANKNET_SOURCE_CONTRACT.md) §3.1) | Typical `scope` | Expected outcome on success |
| ----------- | ------- | --------------------------------------------------------------------------- | --------------- | --------------------------- |
| `DEVELOPMENT` | Local proof / capped run | Development / POC (`page=1`, `limit=10`) | `{ "city": "…", "bank": "…", "pageLimit": 10 }` | `POST .../complete` with `isComplete: false` |
| `TARGETED` | Exhaust the configured launch filters | Complete launch crawl (Bengaluru + Union Bank, paginate all pages) | `{ "city": "…", "bank": "…" }` — no page cap | `POST .../complete` with `isComplete: true` |
| `INVENTORY` | Full source inventory | Full BAANKNET site (no city/bank filter) | Product-defined; not in launch scope | Needs a separate product decision |

**How to choose:** send `DEVELOPMENT` for issue #2-style limited runs; send `TARGETED` when paginating until source termination under the launch filters; do **not** send `INVENTORY` until full-site discovery is approved.

`mode` declares **intent** at run start. `isComplete` on `/complete` reports **outcome** at run end. They are independent — a `TARGETED` run that stops early still sends `isComplete: false`.

---



## 2. Batch envelope, identifiers, sequence, idempotency



### Wire body (sent to API)

- `contractVersion`
- `batchId` — client-stable logical batch id
- `sequence` — for a new batch: exactly `lastAcceptedSequence + 1`
- `records[]`



### Local / headers (not all are body fields)

- Source name, crawl-run id, crawl scope, record count
- `Idempotency-Key` HTTP header on every POST



### Record identifiers (BAANKNET)


| Field              | Example           |
| ------------------ | ----------------- |
| `recordKey`        | `BAANKNET:293156` |
| `sourceRecordId`   | `293156`          |
| `sourcePropertyId` | `UBINBLRBLS3654`  |




### Change-hash normalization (`hashVersion` `1`)

`listingHash` and `auctionHash` are SHA-256 over a canonical JSON projection (sorted keys, no
whitespace). Values are normalized before hashing so that the same listing produces the same digest
on any machine:

| Type      | Rule                                                                       |
| --------- | -------------------------------------------------------------------------- |
| Absent    | Empty string, so `null` and a missing field are the same                    |
| Timestamp | Converted to UTC, then `YYYY-MM-DDTHH:MM:SSZ`; sub-second jitter is ignored |
| Date      | `YYYY-MM-DD`                                                                |
| Number    | Two decimal places, half-up — money and area, identical to the wire value   |
| Images    | Sorted identifiers, so ordering changes are not changes                     |

Timestamps must never be normalized through the local timezone, and money must never round
differently from the payload, or a digest would describe values the API never received. Full
field manifest and version rules: [`CHANGE_HASHES_V1.md`](CHANGE_HASHES_V1.md).

### Idempotent replay

- Same body + same `Idempotency-Key` → safe exact replay; same semantic result
- Same key + different body → `409`; stop and fix
- Timeout / lost response → acceptance unknown; retry identical body + key; **do not** advance checkpoint

---



## 3. Durable backend acceptance

Durable acceptance means the API has stored the batch and per-record outcomes and returned committed `status: "ACCEPTED"`.

It does **not** mean reviewed, approved, or published. An HTTP connection alone is not acceptance.


| Outcome                                                                | Checkpoint                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------- |
| Envelope OK → batch `ACCEPTED` (including mixed VALID/INVALID records) | May advance after all batches for the page are accepted |
| Envelope / version / size / duplicate-key / sequence failure           | No batch stored; do **not** advance                     |


---



## 4. Checkpoint contents and advance rule



### Contents (minimum)

- Crawl-run identifier
- Source name and crawl scope
- Last durably completed page / cursor / discovery state
- Next discovery state when the source provides one
- Last accepted batch sequence
- Contract / configuration version for resume compatibility
- Update timestamp



### Advance rule

> Never advance the checkpoint until the batch is durably accepted. If one page produces multiple batches, advance only after **all** of those batches are accepted.

```text
Page fetched
  → Batch 1 accepted
  → Batch 2 accepted
  → Batch 3 fails
  → checkpoint remains before this page
```

On restart, reprocess the page; batch idempotency prevents duplicate ingestion.

Scraper implementation (issue #10): local JSON checkpoint files under `INGESTION_CHECKPOINT_DIR`, one per `clientRunId`, behind the `CheckpointStore` interface.

---



## 5. Complete-run, failed-run, and partial-run reporting

Issue #12 uses three outcome classes. Stale-listing inventory rules: [`STALE_LISTING_INVENTORY.md`](STALE_LISTING_INVENTORY.md).

The table below maps each outcome class to the scraper action.


| Outcome class | When | Action |
| ------------- | ---- | ------ |
| **Complete-run** — limited / targeted / development end | Run finished under a cap or before full inventory | `POST .../complete` with `isComplete: false` |
| **Complete-run** — full inventory exhausted | All pages processed under launch filters, no cap | `POST .../complete` with `isComplete: true` |
| **Partial-run** | Some pages/batches accepted, then interrupt or abort with resume planned | Keep checkpoint; leave API run open; **do not** call `/fail` |
| **Failed-run** | Permanent error, retries exhausted, or abandoned with no resume | `POST .../fail` (e.g. `SCRAPER_ABORTED`) |

**Partial-run** means discovery or submission stopped before the run reached its declared end, but the
scraper intends to resume from the checkpoint. Do not call `/fail` — that marks the API run
terminal. **Failed-run** means the run is done and will not resume without starting a new
`clientRunId`.

---



## 6. Backend endpoints and example payloads

The endpoint table is **proposed** — these routes are not implemented in `auctra-api` yet, and the
status endpoint has no response schema in the pinned manifest. Confirm paths with the API owner
before writing the HTTP client. Request and response **bodies** below are frozen and validate
against the pinned schemas.


| Step           | Endpoint *(proposed)*                              | Pinned schema      |
| -------------- | -------------------------------------------------- | ------------------ |
| Start / resume | `POST /api/v1/ingestion/runs`                      | `runStart.*`       |
| Status         | `GET /api/v1/ingestion/runs/:crawlRunId`           | none — needs one   |
| Batch          | `POST /api/v1/ingestion/runs/:crawlRunId/batches`  | `batch.*`          |
| Complete       | `POST /api/v1/ingestion/runs/:crawlRunId/complete` | `complete.request` |
| Fail           | `POST /api/v1/ingestion/runs/:crawlRunId/fail`     | `fail.request`     |


Headers on every POST:

```text
Authorization: Bearer <opaque scraper credential>
Idempotency-Key: <stable high-entropy key for this logical request>
Content-Type: application/json
```

Limits (default v1): max 100 records/batch, max 1 MiB body. Prefer the lower of local and server-returned limits.

### Start — request

```json
{
  "contractVersion": "1.0",
  "clientRunId": "16f64af4-b6dc-4bd2-86d7-bb25e277f798",
  "mode": "TARGETED",
  "scope": {
    "city": "Bengaluru",
    "bank": "Union Bank",
    "pageLimit": 10
  },
  "startedAt": "2026-08-15T08:30:00Z",
  "scraperVersion": "git-sha-or-release"
}
```



### Start — response `data`

```json
{
  "crawlRunId": "00000000-0000-4000-8000-000000000001",
  "clientRunId": "16f64af4-b6dc-4bd2-86d7-bb25e277f798",
  "contractVersion": "1.0",
  "status": "STARTED",
  "lastAcceptedSequence": 0,
  "limits": {
    "maxBatchRecords": 100,
    "maxBodyBytes": 1048576
  }
}
```



### Batch — request

```json
{
  "contractVersion": "1.0",
  "batchId": "client-stable-logical-batch-id",
  "sequence": 1,
  "records": [
    {
      "recordKey": "BAANKNET:BN123",
      "sourceRecordId": "BN123",
      "sourcePropertyId": null,
      "sourceUrl": "https://example.invalid/listing/BN123",
      "observedAt": "2026-08-15T08:31:00Z",
      "identity": {
        "strategy": "SOURCE_ID",
        "fallbackFingerprint": null,
        "fingerprintVersion": null
      },
      "hashes": {
        "listingHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "auctionHash": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "hashVersion": "1"
      },
      "property": {
        "propertyType": "OTHER",
        "title": null,
        "description": null,
        "address": {
          "line1": "source address",
          "city": "Bengaluru",
          "state": "Karnataka",
          "postalCode": null,
          "country": "IN"
        },
        "area": { "value": "1200.00", "unit": "SQ_FT" }
      },
      "auction": {
        "bankName": "Union Bank",
        "bankBranch": null,
        "reservePrice": { "amount": "5500000.00", "currency": "INR" },
        "emdAmount": null,
        "auctionStartsAt": "2026-09-10T05:30:00Z",
        "auctionEndsAt": null,
        "status": "SCHEDULED"
      },
      "documents": []
    }
  ]
}
```



### Batch — response `data`

```json
{
  "crawlRunId": "00000000-0000-4000-8000-000000000001",
  "batchId": "client-stable-logical-batch-id",
  "sequence": 1,
  "status": "ACCEPTED",
  "recordCount": 2,
  "validCount": 1,
  "invalidCount": 1,
  "results": [
    { "recordKey": "BAANKNET:BN123", "status": "VALID", "errors": [] },
    {
      "recordKey": "BAANKNET:BN124",
      "status": "INVALID",
      "errors": [
        {
          "code": "MISSING_REQUIRED_FIELD",
          "path": "property.address.line1",
          "message": "Required field is missing"
        }
      ]
    }
  ]
}
```



### Complete — request

```json
{
  "contractVersion": "1.0",
  "endedAt": "2026-08-15T09:30:00Z",
  "lastSequence": 4,
  "discoveredCount": 190,
  "submittedRecordCount": 180,
  "locallyRejectedCount": 10,
  "isComplete": false
}
```



### Fail — request

```json
{
  "contractVersion": "1.0",
  "endedAt": "2026-08-15T09:00:00Z",
  "lastAttemptedSequence": 3,
  "lastAcknowledgedSequence": 2,
  "error": {
    "code": "SOURCE_RETRY_EXHAUSTED",
    "message": "Safe summary without secrets",
    "retryable": false
  }
}
```

`error.code` on `/fail` is **scraper-defined** *(proposed)* — the schema accepts any string of
1–120 characters. `SOURCE_RETRY_EXHAUSTED` and `SCRAPER_ABORTED` are scraper vocabulary, not API
envelope codes. Ask the API owner whether to enumerate these on their side. `message` must stay a
safe summary: no credentials, tokens, or source payloads.

### Validation error codes — frozen (API #7)

The API owns these codes in `auctra-api/contracts/ingestion/v1/error-codes.json`. The scraper must
handle them when parsing batch responses and envelope failures. They are **not** the same as
scraper `/fail` codes above.


| Layer | Code | Typical cause |
| ----- | ---- | ------------- |
| Envelope | `UNSUPPORTED_CONTRACT_VERSION` | `contractVersion` ≠ `1.0` |
| Envelope | `MALFORMED_ENVELOPE` | Missing required field or wrong shape |
| Envelope | `PAYLOAD_TOO_LARGE` | Body or batch exceeds limits (100 records / 1 MiB) |
| Envelope | `DUPLICATE_RECORD_KEY` | Same `recordKey` twice in one batch *(JSON schema passes; API rejects at parse time — prevent client-side)* |
| Record | `MISSING_REQUIRED_FIELD` | Required record field absent |
| Record | `INVALID_FIELD_TYPE` | Wrong JSON type |
| Record | `INVALID_ENUM_VALUE` | Value not in allowed enum |
| Record | `INVALID_MONEY_FORMAT` | `amount` not a two-decimal string |
| Record | `INVALID_TIMESTAMP` | Timestamp not `…Z` |
| Record | `INVALID_URL` | `sourceUrl` not a valid URL |
| Record | `INVALID_HASH_FORMAT` | Hash not 64-char hex |

Record-level codes appear inside batch `results[].errors[]` when `status` is `INVALID`. Envelope
codes reject the whole request before a batch is stored.

---



## 7. Temporary, permanent, and validation failures

See also **Validation error codes** in §6 for the frozen API code list.


| Kind                | Examples                          | Scraper action                               | Checkpoint                    |
| ------------------- | --------------------------------- | -------------------------------------------- | ----------------------------- |
| Temporary           | timeout, 5xx, 429                 | Retry same body + key; respect `Retry-After` | Unchanged                     |
| Permanent           | 401, 403                          | Stop; fix credential / admin                 | Unchanged                     |
| Envelope validation | 400/422, 413, bad version         | Fix payload; do not blind-retry              | Unchanged                     |
| Conflict            | 409                               | Stop or reconcile via GET                    | Unchanged                     |
| Record validation   | `INVALID` inside `ACCEPTED` batch | Continue unrelated work                      | May advance after page accept |


---



## 8. Backend-owned implementation dependencies

Listed separately. The scraper does **not** own:

- Scraper / source authentication and authorization
- Server-side contract, envelope, and record validation
- Durable idempotent batch and per-record persistence
- Human review / correction
- Canonical property and auction persistence
- Publication and public visibility

---



## 9. Review gate

This contract must be reviewed with the API owner before client (HTTP) implementation begins.