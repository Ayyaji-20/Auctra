# Dead code and duplication inventory

Repo: `auctra-scrapers` at `5792a6b` (after the C1 merge). Read-only review; nothing has been removed.

## How it was checked

- **AST scan:** every top-level function, class, method and UPPER_CASE constant in `config/`, `ingestion/`, `models/`, `scrapers/`, `services/`, `utils/` and `run.py`. Each name was counted as a whole word separately in production code (minus its own `def` line), `tools/` and `tests/`.
  - pyflakes and vulture are not installed, so the scan is a custom script.
- **Manual grep:** everything the scan can't see, which is names too common to count (`save`, `dead_letter`), dataclass fields, dead branches inside functions, and package re-exports.
- **Dynamic use:**
  - every `getattr`/`hasattr` string in production code was compared against the list;
  - every `patch("…")` target in tests was checked;
  - the `registry.py` source strings and the pyproject `[project.scripts]` (`auctra-run`, `baank-net`, `checkpointctl`) were checked.
  - None of these refer to an item marked A below.
- **Excluded as false positives:** these look unused but the framework calls them.
  - 16 `@field_validator`/`@model_validator` methods in `config/settings.py`, 1 in `daemon_config.py`, 11 in `baank_net/config.py` and 1 in `c1_bankeauction/config.py` (pydantic calls them);
  - `_DetailParser.handle_*` in `c1_bankeauction/detail.py` (`HTMLParser` callbacks).

**Status key:**
- **A:** not used anywhere.
- **B:** used only by tests.
- **C:** used only by tools or scripts.
- **D:** used in production (listed only where it matters).

## 1. Status A: not used anywhere (safe to remove)

| Item | Kind | File:line | Status | Evidence | Safe to remove? | Notes |
|---|---|---|---|---|---|---|
| `BatchBuffer.clear_unconfirmed` | method | ingestion/v1/batching.py:203 | A | 0 refs in production, tests or tools | Yes | |
| `DocumentRef.is_uploaded` | method | models/auction.py:79 | A | 0 refs | Yes | |
| `WAIT_STATES` | const | scrapers/base/daemon.py:32 | A | 0 refs | Yes | |
| `SOURCE_DETAIL_URL` | const | scrapers/sources/baank_net/constants.py:10 | A | 0 refs | Yes | |
| `LocalJsonBatchSink.written_batches` | property | scrapers/sinks/local_json.py:37 | A | 0 refs | Yes | `_written` list then has no reader either |
| `BaankNetScraper._open_crawl_run_context` | method | scrapers/sources/baank_net/scraper.py:243 | A | 0 refs; `run/lifecycle.py` calls the free function directly | Yes | One-line pass-through |
| `BaankNetScraper._drain_work_queue_at_start` | method | scraper.py:247 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._on_page_listings` | method | scraper.py:251 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._on_page_accepted` | method | scraper.py:259 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._close_crawl_run` | method | scraper.py:268 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._settle_final_discovery` | method | scraper.py:285 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._finish_enumeration` | method | scraper.py:289 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._load_resume_checkpoint` | method | scraper.py:345 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._resume_run_identity` | method | scraper.py:353 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._new_run_identity` | method | scraper.py:361 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._resolve_scraper_credential` | method | scraper.py:423 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._durable_last_accepted_batch_sequence` | method | scraper.py:464 | A | 0 refs | Yes | pass-through |
| `BaankNetScraper._map_one_listing` | method | scraper.py:787 | A | 0 refs | Yes | |
| `BaankNetScraper._assemble_mapped_record` | method | scraper.py:914 | A | 0 refs | Yes | |
| `PropertyWorkQueueProcessor.assert_queue_available_for_run` | method | scrapers/workers/processor.py:153 | A | 0 refs; callers use the free function `assert_no_foreign_run_messages` | Yes | |
| `PropertyWorkQueueProcessor._handle_message` | method | processor.py:216 | A | 0 refs; `message_handler.py` does the work | Yes | |
| `PropertyWorkQueueProcessor._flush_due_batches` | method | processor.py:242 | A | 0 refs | Yes | |
| `PropertyWorkQueueProcessor._release_remaining_in_receive_batch` | method | processor.py:260 | A | 0 refs | Yes | |
| `WorkerSessionRegistry.register_authoritative_recovery` | method | scrapers/workers/session.py:550 | A | 0 refs | Yes | See B: the `authoritative_recover_fn` hook is never set in production |
| `RunOutcomeStore.skipped_count` | method | scrapers/workers/stores.py:86 | A | 0 refs | Yes | |
| `BatchAcceptResult.from_records` | classmethod | services/auctra_api/models.py:108 | A | 0 refs | Yes | |
| `C1Scraper.scrape` | method | scrapers/sources/c1_bankeauction/scraper.py:224 | A | 0 refs in production, tests or tools; `c1_bankeauction/run.py` uses `discover()`/`process()` | Yes, with the base-class change | Exists only because `BaseScraper` declares `scrape` |
| `C1Scraper.parse_response` | method | c1_bankeauction/scraper.py:221 | A | Only raises `NotImplementedError` | With the base-class change | Forced by the abstract `BaseScraper.parse_response` |
| `ingestion/v1/__init__.py` re-exports | package API | ingestion/v1/__init__.py:1-18 | A | No `from ingestion.v1 import …` anywhere | Yes (leave the file empty) | Everything imports the submodules directly |
| `Address.line2` | field | models/auction.py:34 | A | Defined; never set, read or serialized | Yes | |
| `contact_email` | field | models/auction.py:159 | A | Same | Yes | |
| `key_risks` | field | models/auction.py:160 | A | Same | Yes | |
| `due_diligence_summary` | field | models/auction.py:161 | A | Same | Yes | |
| `is_canceled` | field | models/auction.py:165 | A | Same | Yes | Auction cancellation is never sent (see the serializer status gap in the bug list) |
| `scrapers/sources/baank_net/run.py` | file | scrapers/sources/baank_net/run.py | A | The `run/` package shadows it on import (`import …baank_net.run` loads `run/__init__.py`). Nothing references the file path | Yes | Only reachable as `python scrapers/sources/baank_net/run.py`, which duplicates `python run.py baanknet` |

### Dead branches and no-op code inside used functions

| Item | Kind | File:line | Status | Evidence | Safe to remove? | Notes |
|---|---|---|---|---|---|---|
| `if result is None:` branch | dead branch | scrapers/handoff/coordinator.py:119-142 | B | The `BatchSink.accept_batch` Protocol returns `BatchAcceptResult`; both real sinks always return one. Only a test fake (`tests/scrapers/handoff/test_coordinator.py:54`) returns `None` | Yes, after fixing the fake | Duplicates the result-building in `LocalJsonBatchSink.accept_batch` (local_json.py:74) |
| `failed` list and its loop | dead branch | scrapers/workers/session.py:711, 761-766 | A | The list is created and iterated but never appended to | Yes | |
| `may_report_run_complete(scrape_error=None, run_aborted=False, http_sink=True)` | constant call | scrapers/workers/session.py:288 | A | All arguments are constants, so it always returns `True` | Yes (inline `True`) | Still used for real in `run/finalization.py:125` |
| `classify_areas` | no-op function | scrapers/sources/baank_net/mapping/fields.py:451 | D (no-op) | Returns its four inputs unchanged; one caller at record.py:184 | Yes (inline) | Docs still describe the old area-swap logic |
| `start_discovery_progress(crawl_run, resume_requested)` | unused parameters | scrapers/sources/baank_net/discovery/walk.py:29-36 | D | `del crawl_run, resume_requested` on the first line | Drop the parameters | |
| `ListingIdentity.ambiguous` | field never read | ingestion/v1/identity.py:25 (computed at :107) | B | Computed for every record and read only by `tests/ingestion/v1/test_identity.py:92` | Yes (and `_is_ambiguous_fallback` :69) | Either wire it into review flags or drop it |
| `CrawlRunStatus.raw` | field never read | services/auctra_api/models.py:307 | B | Set at :324; read nowhere; tests only construct it | Yes | |

## 2. Status B: used only by tests

| Item | Kind | File:line | Status | Evidence | Safe to remove? | Notes |
|---|---|---|---|---|---|---|
| `BaseScraper.run` and `_validate` | method | scrapers/base/base_scraper.py:139 | B | Only `tests/scrapers/test_base_scraper.py` calls `.run()` | Yes, with the base-class redesign | Legacy "scrape → validate" path neither source uses in production |
| `BaseScraper.scrape`/`parse_response` (abstract) | method | base_scraper.py:128-137 | B | BaankNet overrides `scrape`; C1 stubs both (above) | Redesign | Forces dead stubs on every source |
| `BaankNetScraper.parse_response` | method | baank_net/scraper.py:801 | B | 6 test refs; no production caller | Yes, with the tests | Legacy single-page path |
| `BaankNetScraper._map_listing_refs` | method | scraper.py:849 | B | Only called from `parse_response` | With the above | |
| `BaankNetScraper._extract_properties` / `_try_map_item` | method | scraper.py:907 / :910 | B | 8 / 9 test refs | Move the tests to `mapping/listing_pipeline` | Test conveniences on the production class |
| `BaankNetScraper._effective_batch_size` | method | scraper.py:419 | B | 4 test refs | Yes | |
| `LocalFileCheckpointStore.save` | method | scrapers/crawl/local_checkpoint.py:92 | B | No production `.save(`; 6 test files | Yes, after switching tests to `create`/`update` | Bypasses the locked update path |
| `CrawlCheckpoint.after_page_accepted` | method | scrapers/crawl/checkpoint.py:209 | B | 2 test refs | Yes | |
| `CrawlCheckpoint.with_outcomes` | method | checkpoint.py:271 | B | 11 test refs | Keep as a test helper or move it to tests | |
| `CrawlCheckpoint.with_discovery_progress` / `with_processing_progress` | method | checkpoint.py:315 / :328 | B | 3 / 1 test refs | Yes | |
| `CrawlCheckpoint.confirm_backend_cancellation` / `is_terminal` / `is_cancelling` | method | checkpoint.py:387 / :396 / :400 | B | 2 test refs each | Yes | |
| `PageHandoffCoordinator.submit_page_batches` | method | scrapers/handoff/coordinator.py:57 | B | 3 test refs | Yes | |
| `HttpBatchSink.accepted_batches` (+ `_accepted` list) | property | scrapers/sinks/http_batch.py:115 | B | 2 test refs | Yes | The list holds every accepted result in memory for the whole run |
| `HttpRuntimeConfigClient.last_config` | property | scrapers/base/runtime_config.py:149 | B | 2 test refs | Optional | |
| `BatchBuffer.rollback_unaccepted` | method | ingestion/v1/batching.py:220 | B | 2 test refs | Yes | |
| `supports_stale_review` | func | ingestion/v1/inventory.py:53 | B | 4 test refs | Yes | |
| `assert_manifest_pin_matches_api` | func | ingestion/v1/manifest.py:24 | B | `test_manifest_pin.py` | Keep | Legitimate contract guard |
| `RunResumePlan.starts_new_run` / `find_resumable_checkpoint` | prop / func | baank_net/checkpoint_policy.py:52 / :178 | B | 4 / 2 test refs | Yes | |
| `e2e_reconcile` module (3 functions) | module | baank_net/e2e_reconcile.py:27,38,67 | B | Used by `tests/integration` only | Move to `tests/integration/` | Test support kept in the production package |
| `resolve_required_fields` | func | baank_net/mapping/record.py:111 | B | 3 test refs | Yes, or keep for tests | |
| `PropertyWorkQueue.dead_letter` (Protocol) + `SqsPropertyWorkQueue.dead_letter` + in-memory | method | workqueue/base.py:28, sqs.py:304, in_memory.py:104 | B | No production `.dead_letter(` caller (production uses `publish_dead_letter`) | Yes (all three) | |
| `WorkerSessionRegistry.is_blocked` | method | workers/session.py:547 | B | 4 test refs | Optional | |
| `authoritative_recover_fn` parameter and its 2 branches | param | workers/session.py:533, 589, 636 | B | Never passed in production (`baank_net/worker.py` builds the registry without it) | Decide: wire it up or remove it | Without it, blocked runs only clear on worker restart (bug 7/8) |
| `RunOutcomeStore.write_marker` / `accepted_count` / `accounted_count` | method | workers/stores.py:57 / :78 / :98 | B | 3 / 2 / 8 test refs | Yes (keep `accounted_count` if tests need it) | |
| `ReceiptOwnershipTracker.tracked_count` / `is_unadmitted` | method | workqueue/lease.py:58 / :143 | B | 1 / 2 test refs | Yes | |
| `InMemoryPropertyWorkQueue` (whole module) | module | scrapers/workqueue/in_memory.py | B | 51 test refs; `factory.py` creates SQS only | Move to `tests/fakes/` | Test double in the production package. It reuses one receipt handle per message, unlike SQS |
| `c1_bankeauction.assets.upload_assets` | func | c1_bankeauction/assets.py:33 | B | 2 test refs; the local `run.py` doesn't upload | **Keep** | Needed by the planned C1 worker (plan B6) |
| `c1_bankeauction.area.find_area` | func | c1_bankeauction/area.py:182 | B | 6 test refs; production uses `find_areas` | Optional | |
| `c1_bankeauction.price_split.rupees_to_paise` | func | c1_bankeauction/price_split.py:26 | B | 5 test refs | Optional | |

## 3. Status C: tools and scripts

| Item | Kind | File:line | Status | Evidence | Safe to remove? | Notes |
|---|---|---|---|---|---|---|
| `tools/inspect_baanknet.py` | script | tools/inspect_baanknet.py:15 | C | Not in pyproject scripts, docs or tests | Owner's call | Calls the private `BaankNetScraper._fetch_property_detail_record` |
| `tools/sample_c1_bankeauction.py` | script | tools/sample_c1_bankeauction.py | C | Referenced in `docs/C1_BANKEAUCTION_CODE_GUIDE.md:506` and the live-crawl plan | Keep | Development cap tool |
| `tools/checkpoints.py` | script | tools/checkpoints.py | D | pyproject `checkpointctl` | Keep | Has its own ISO parser (duplication 6) |

## 4. Unused and indirect imports

| Item | Kind | File:line | Status | Evidence | Safe to remove? | Notes |
|---|---|---|---|---|---|---|
| `LeaseResolution`, `MessageLease`, `ReceiptStage` | import | scrapers/workers/processor.py:29 | A | Each name appears only on the import line; no one imports them via `processor` | Yes | |
| `RunFailureContext` | re-export | processor.py:26 | D (indirect) | Imported from `processor` by `run/finalization.py:25` | Import it from `workers.types` instead | |
| `map_indian_state` | re-export | baank_net/mapping/fields.py:9 | D (indirect) | `mapping/record.py:26` imports it from `fields` | Import it from `utils.indian_states` | `# noqa` re-export left by the C1 merge |
| `from …mapping.fields import *` | star re-export | baank_net/mapping/__init__.py:3 | D | `asset_kind.py:10`, `discovery/page.py:9` and two test files import through the package | Replace with explicit imports | |

## 5. Duplication clusters

| # | Logic | Copies (file:line) | Canonical | Notes |
|---|---|---|---|---|
| 1 | Retryable HTTP status set `{408,425,429,500,502,503,504}` | utils/http_client.py:40; services/auctra_api/errors.py:6; scrapers/handoff/policy.py:78 (inline); scrapers/workers/failure_policy.py:134 (inline) | `utils/http_client.DEFAULT_RETRYABLE_STATUS_CODES` | `baank_net/worker.py:197` uses the `errors.py` copy |
| 2 | HTTP send-with-retry loop | utils/http_client.py:209; utils/binary_http.py:174 | One shared loop in `utils/http_client.py` | They already share `TRANSIENT_NETWORK_ERRORS` and `retry_after_delay` |
| 3 | Header lookup helpers | utils/http_client.py:282 `_header_value`; utils/binary_http.py:221 `_header_map`, :227 `_header_value` | One helper in `utils/http_client.py` | |
| 4 | Outer retry and backoff loops | handoff/coordinator.py:94 (+ `_backoff_delay` :228); handoff/run_lifecycle.py:98; workqueue/sqs.py:132 | A small backoff helper next to `utils/retry.py` (`workqueue/backoff.py` already exists) | Stacks with the inner HTTP retries: about 25 attempts per batch |
| 5 | `fetch()` (headers, params, logging, GET/POST, error mapping) | scrapers/base/base_scraper.py:84; baank_net/scraper.py:149 (about 40-line copy to add `pace`) | `BaseScraper.fetch` with a `pace` argument | C1 works around the same gap with `_PacedLimiter` and `type: ignore` (c1 scraper.py:48, :83, :97) |
| 6 | Rate limiters | utils/rate_limiter.py:12 `RateLimiter`; :78 `TieredRateLimiter` | `TieredRateLimiter` (single pace = both delays equal) | `BaseScraper` builds a `RateLimiter` that both sources replace or bypass |
| 7 | ISO timestamp parsing | crawl/checkpoint.py:717 `_parse_iso_utc`; tools/checkpoints.py:522 `_parse_timestamp`; utils/datetime_utils.py:24, :34 | `utils/datetime_utils.parse_iso_datetime_utc` | |
| 8 | Hash normalisation | ingestion/v1/hashes.py:14 `_norm`, :28 `_norm_text`, :32 `_sha256_canonical`; ingestion/v1/identity.py:32, :40, :48; ingestion/v1/normalize.py:5 | `ingestion/v1/normalize.py` (move `_norm`/`_sha256_canonical` there) | **Must stay byte-identical**: these feed `listingHash`/`identityHash` |
| 9 | Exit codes 0/1/2/3 | baank_net/exit_codes.py:6-15; c1_bankeauction/run.py:34-37 | One shared `scrapers/exit_codes.py` | |
| 10 | One-shot run command (sink setup, batch buffer, summary, exit code) | baank_net/run/command.py; c1_bankeauction/run.py | The shared runtime (base-scraper plan) | C1 copy is about 160 lines |
| 11 | Shutdown signal holders | workers/shutdown.py:9 `ShutdownSignal`; base/daemon.py:42 `ShutdownController`; supervisor/runner.py:101 `_ShutdownGate` | `workers/shutdown.ShutdownSignal` | All three convert SIGINT/SIGTERM |
| 12 | "Cancelled run, so delete the message" path | workers/session.py:110; workers/message_handler.py:65, :240, :257; baank_net/worker.py:328 | `WorkerRunSession.is_cancelled` (session.py:97) | Five checks of the same checkpoint status |
| 13 | Dead-letter disposal | workers/processor.py:273 `dead_letter_received_message`, :318 `dead_letter_poison_message`; workers/message_handler.py:646 (inline `publish_dead_letter`) | `processor.py` functions | |
| 14 | Resume progress seeding | baank_net/discovery/walk.py:29 `start_discovery_progress`; :308 `seed_progress_from_resume` | One function | |
| 15 | Batch result building | handoff/coordinator.py:119-142; sinks/local_json.py:74 | `LocalJsonBatchSink` (delete the coordinator branch) | |
| 16 | Positive-number validators | config/settings.py:84-237 (16 `field_validator`s); baank_net/config.py:38-116 (11) | `Field(gt=0)` / `Field(ge=0)` plus one `math.isfinite` check | Pydantic constraints cover most of them |
| 17 | Receipt registration | workers/loop.py:90 and :103 | One call | Same handle registered twice per receive path |

## 6. Dependencies

| Item | Kind | Where | Status | Evidence | Fix |
|---|---|---|---|---|---|
| `pytest`, `iniconfig`, `pluggy`, `packaging`, `Pygments`, `colorama` | dev/test deps in runtime file | requirements.txt | B | Only `tests/` imports `pytest`; the others are pytest's own dependencies | Move to `requirements-dev.txt` (or a `[project.optional-dependencies] dev` group) |
| `referencing` | undeclared direct dep | ingestion/v1/validation.py:12-13 | D | Imported directly; arrives only through `jsonschema` | Declare it in pyproject and requirements |
| `python-dotenv` | indirect | requirements.txt, pyproject | D | Not imported; needed by pydantic-settings for `env_file=".env"` (config/settings.py:75) | Keep |
| `annotated-types`, `pydantic_core`, `typing-inspection`, `typing_extensions` | transitive pins | requirements.txt | D | pydantic's dependencies | Keep as pins, or generate the file from pyproject |
| `botocore` | transitive, unpinned | scrapers/workqueue/sqs.py | D | Imported directly; pinned only through `boto3==1.35.99` | Fine; optionally pin |
| pyproject vs requirements | two sources of truth | pyproject.toml, requirements.txt | | pyproject uses floors (`>=`), requirements uses pins plus dev deps | Pick one (pyproject plus a lock or constraints file) |

## Counts

- **Status A:** 35 items (14 BaankNet pass-throughs, 4 processor methods, 5 model fields, 12 others), 3 unused imports, and 4 dead branches, no-ops or constant calls.
- **Status B:** 30 rows (about 40 symbols), plus 3 fields or branches used only by tests (the coordinator `None` branch, `ambiguous`, `raw`).
- **Status C:** 2 scripts.
- **Duplication:** 17 clusters.
- **Dependencies:** 6 dev packages in the runtime requirements and 1 undeclared direct dependency.

## Done in phase 1

- **Removed (status A):**
  - all items in section 1, except `LocalJsonBatchSink._written`, which is still read to build the run summary (`local_json.py:99`); only the unused `written_batches` property went;
  - the processor's unused lease imports, the dead `failed` list and the constant `may_report_run_complete` call;
  - `classify_areas`, inlined;
  - the unused `start_discovery_progress` parameters;
  - indirect re-imports: `RunFailureContext`, `map_indian_state` and two unused names in `baank_net/scraper.py`.
- **Removed or moved (status B):**
  - the legacy `BaseScraper.run` / `scrape` / `parse_response` / `_validate` path and C1's stub `scrape`/`parse_response`. BaankNet's own `scrape(should_continue=...)` stays, because the run command uses it. Tests that called `scraper.run()` now call `scraper.scrape()`;
  - `dead_letter()` on the protocol, SQS and in-memory queues. Its envelope test now uses `publish_dead_letter` + `delete`;
  - the `authoritative_recover_fn` hook and its test;
  - `InMemoryPropertyWorkQueue` moved to `tests/support/in_memory_queue.py`.
- **Kept on purpose:**
  - `baank_net/e2e_reconcile.py`, because the operator snippet in `docs/BAANKNET_OPERATIONS_RUNBOOK.md:109` imports it (a documented workflow);
  - C1 `upload_assets`, needed by the planned C1 listener.
- **Left for phase 3:** that phase moves or rewrites these modules, so removing them now would mean rewriting tests twice.
  - BaankNet `parse_response`, `_map_listing_refs`, `_extract_properties`, `_try_map_item` and `_effective_batch_size`. Their tests cover page parsing and mapping.
  - The checkpoint, coordinator, sink and lease test-only helpers.
- **Not touched:**
  - status C tools;
  - unused imports that already existed in some test files.
