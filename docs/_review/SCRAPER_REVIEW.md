# Scraper codebase review and refactoring plan

Repo: `auctra-scrapers` at `5792a6b` (`feat/active-auctions`, C1 merged). API: `auctra-api` at `9298829`
(`refactored-branch`, regional area units merged). Review only; no code changed.

Detailed evidence:

| File | Covers |
|---|---|
| [dead_code.md](dead_code.md) | every dead or test-only item with grep evidence, 17 duplication clusters, dependencies |
| [listener.md](listener.md) | the SQS consumer: flow, every import edge, message contract, problems |
| [c1_gaps.md](c1_gaps.md) | what C1 has, what is missing, C1 bugs |

Labels used below: **Existing** = how it works today. **Problem** = verified issue. **Proposed** = change.

---

## 1. Current architecture

### Existing

```
python run.py scrapers                    supervisor: reads config/scrapers.yaml, starts per source:
 ├─ run.py baanknet worker                  the SQS consumer (the "listener", see section 4)
 └─ run.py baanknet daemon                  the producer
python run.py baanknet run                one-shot local run (daemon + processing in one process)
```

| Area | Folder | Role | Size |
|---|---|---|---|
| Contract | `ingestion/v1/` | envelope, hashes, identity, serializer, schema validation | ~1.3k lines |
| Asset upload | `ingestion/assets/uploader.py` | presign → PUT → complete | 650 |
| API client | `services/auctra_api/` | transport, ingestion calls, error types | ~950 |
| Base class | `scrapers/base/` | `BaseScraper`, generic daemon loop, runtime config | ~650 |
| Run engine pieces | `scrapers/crawl/`, `handoff/`, `sinks/` | checkpoints, cancellation, batch hand-off, HTTP/local sinks | ~2.4k |
| Listener | `scrapers/workers/`, `workqueue/` | SQS consumer, leases, heartbeat, completion | ~3.3k |
| Supervisor | `scrapers/supervisor/` | process start/restart | ~380 |
| BaankNet | `scrapers/sources/baank_net/` | site logic **and** most run wiring | ~5.5k |
| C1 | `scrapers/sources/c1_bankeauction/` | site logic + own one-shot runner | ~2.2k |
| Shared helpers | `utils/`, `config/`, `models/` | HTTP, rate limit, locks, settings, record model | ~1.9k |

### Problems

1. **`BaseScraper` doesn't describe how sources really run.** Its contract is `build_payload → scrape →
   parse_response`, a single-request model that only BaankNet's legacy path and tests use. Both real
   sources override `fetch` to add pacing (BaankNet copies ~40 lines; C1 hacks the rate limiter with
   `type: ignore`). C1 has to implement `scrape`/`parse_response` as dead stubs.
2. **The run engine lives inside BaankNet.** `baank_net/run/*`, `daemon.py`, `worker.py`,
   `checkpoint_policy.py` and much of `scraper.py` (944 lines) are generic, but tied to
   `BaankNetScraper`. The run code touches ~50 members of the scraper, many private
   (`_active_checkpoint_store`, `_drained_auctions`…). It's one class spread over files, not a black box.
3. **So C1 can't plug in.** It wrote its own one-shot runner and copied exit codes, and has no daemon,
   listener, checkpoint, resume or API sink.
4. **Page numbers are baked into the engine** (checkpoint `nextPage`, message `discoveredOnPage`).
   C1 walks state × price window × offset, so it has no page number.
5. **The listener isn't a black box** (section 4).

---

## 2. Dead code and duplication

Full tables with evidence in [dead_code.md](dead_code.md). Checked by AST scan plus grep, including
`getattr` strings, test `patch(...)` targets, registry strings and pyproject scripts.

| Status | Count | Examples | Action |
|---|---|---|---|
| **A: unused anywhere** | 35 items, 3 imports, 4 dead branches | 14 one-line pass-throughs on `BaankNetScraper`; 4 `processor.py` methods; `baank_net/run.py` (shadowed by `run/`); 5 never-set model fields; C1 `scrape`/`parse_response` stubs; no-op `classify_areas`; never-filled `failed` list | Remove |
| **B: used only by tests** | ~40 symbols | legacy `BaseScraper.run` path; `InMemoryPropertyWorkQueue`, `e2e_reconcile` (test support in production package); `dead_letter()`; `authoritative_recover_fn` | Remove with their tests, or move to `tests/support/`. **Keep** C1 `upload_assets` (the C1 listener needs it) |
| **C: tools only** | 2 | `tools/inspect_baanknet.py` calls a private scraper method | Point it at a public method |

**Duplication worth fixing** (17 clusters, top ones):

| Logic | Copies | Keep |
|---|---|---|
| `fetch()` with pacing | `BaseScraper`, BaankNet copy, C1 workaround | one `BaseScraper.fetch(pace=…)` |
| Retryable status set | 4 places | `utils/http_client` |
| HTTP retry loops | `http_client`, `binary_http` + 3 outer backoff loops (≈25 attempts per batch) | one loop + one backoff helper |
| Exit codes, one-shot run command | BaankNet and C1 | shared runtime |
| Shutdown handling | 3 classes | one |
| ISO date parsing | 3 places | `utils/datetime_utils` |
| Hash normalisation | `hashes.py`, `identity.py`, `normalize.py` | `normalize.py` (**output must stay byte-identical**) |
| Positive-number validators | 27 hand-written | `Field(gt=0)` |

**Dependencies:** pytest and 5 of its dependencies are in runtime `requirements.txt`; `referencing` is
imported but undeclared; `pyproject.toml` and `requirements.txt` disagree (two sources of truth).

---

## 3. Base Scraper and source structure

### Proposed

**Every source is independent and has its own scraper, daemon and listener.** Each one inherits a base
class that holds the shared logic and adds only what its site needs. Sources never import each other,
so you can run BaankNet, stop C1 and start a third source on its own.

| Base class (`scrapers/base/`) | Holds (written once) | Source child class (`sources/<name>/`) |
|---|---|---|
| `BaseScraper` | HTTP, pacing, retries, logging, skip records | site requests, discovery, mapping |
| `BaseDaemon` | schedule check with the API, run start/resume, checkpoint, enqueue, cancellation | `BaankNetDaemon`, `C1Daemon`: usually just names its scraper; overrides only if the site needs it |
| `BaseListener` | queue receive, leases, heartbeat, batching, asset upload, hand-off, run completion | `BaankNetListener`, `C1Listener`: same |

C1 inherits from the **base** classes, not from BaankNet. Today that shared code happens to sit inside
the BaankNet folder; the refactor moves it up into the base classes.

Per-source independence at runtime:

| Per source | How |
|---|---|
| Own processes | `run.py <source> daemon` and `run.py <source> listener`, startable alone |
| Own on/off switch | `config/scrapers.yaml` → `baanknet: true`, `c1bankeauction: false` |
| Own queue, credential, checkpoint folder, config, schedule | already the plan; schedule is per source in the API |
| Failure stays local | **Problem today:** when one process runs out of restarts, the supervisor stops every source (`supervisor/runner.py:55`). **Fix:** stop only that source, keep the others running, reset the restart budget over time |

The one thing that is shared on purpose: a fix in a base class reaches every source. A shared
conformance test suite runs against every source, so such a change can't silently break one.

### `BaseScraper`

```python
class BaseScraper(ABC):
    """Shared by every source: HTTP, pacing, retries, logging, skip/error records."""

    name: ClassVar[str]                 # "baank_net"
    record_key_prefix: ClassVar[str]    # "BAANKNET"

    def __init__(self, settings: Settings, config: SourceConfig) -> None: ...

    # shared, not overridden
    def fetch(self, path, *, method="GET", params=None, body=None, form_data=None,
              headers=None, pace: Pace = Pace.DETAIL) -> HttpResponse: ...
    def skip(self, item_id: str, reason: str) -> Skip: ...

    # each source implements
    @abstractmethod
    def scope(self) -> JsonObject:
        """Filters sent with run start."""
    @abstractmethod
    def discover(self, resume: JsonObject | None) -> Iterator[DiscoveryPage]:
        """Walk the listings. Each page = rows + an opaque cursor to resume after it."""
    @abstractmethod
    def process_listing(self, listing: JsonObject) -> AuctionRecord | Skip:
        """Fetch detail, map to the Auctra record (with document/photo refs)."""

    # optional hook
    def asset_uploader(self, sink: BatchSink) -> RecordAssetUploader | None:
        return None


@dataclass
class DiscoveryPage:
    listings: list[JsonObject]
    cursor: JsonObject                  # BaankNet {"page": 5}; C1 {"state": "27", "priceFrom": …, "offset": 40}
    expected_total: int | None = None   # lets the engine detect short crawls (bug 9)
```

Rules:

- **A source folder contains only that site:** request building, parsing, mapping, detail fetch,
  asset kinds, URLs, config, fixtures. No checkpoint, queue, sink or API code.
- **Dependencies go one way:** sources import `scrapers.base`, `models`, `utils`. Base classes never
  import a source. Sources never import each other.
- **Adding a source** = new folder with a `BaseScraper` subclass (3 methods + mapping) and small
  `BaseDaemon`/`BaseListener` subclasses, one registry line, one `scrapers.yaml` line. It gets
  schedule, resume, completion and retries from the base classes.
- **One shared conformance test** runs against every source's fixtures (cursor resume, record or skip,
  key prefix).

---

## 4. Listener review

Full detail in [listener.md](listener.md).

### Existing

**No code is named "listener".** The component that fits is the **SQS worker**: an always-on process
that receives a queue message per listing, fetches the detail page, maps it, uploads files, batches
records to the API and completes the run. (The daemon is the producer/scheduler; the supervisor only
starts processes; the API's own SQS workers are unrelated.)

- Generic consumer code: `scrapers/workers/` (loop, session, message handling, completion) and
  `scrapers/workqueue/` (SQS, leases, heartbeat).
- Its entry point and session wiring live in BaankNet: `baank_net/worker.py` (428 lines) and
  `BaankNetScraper.open_worker_session` (`scraper.py:573-644`).
- Started by the supervisor as `run.py baanknet worker`.

### Does it meet the requirements?

| Requirement | Today |
|---|---|
| Dedicated `listener` directory | **No.** Split across `workers/`, `workqueue/` and `baank_net/` |
| Independently executable in this repo | **Partly.** `run.py baanknet worker` works, but only for BaankNet |
| Runnable from a sibling repo later | **No.** No entry point or listener-only settings; message schema exists only as Python |
| Separate from scraping logic | **Partly.** `workers/` never imports `baank_net`, but wiring sits in the source and the processor is driven through private fields |
| Modular | **No.** `message_handler.py`/`drain.py` read processor privates 100+ times (`_state` 29×, `_logger` 30×, `_queue` 16×); methods swapped at runtime (`session.py:73,86`, `worker.py:383`); 3 shutdown classes, one raising `KeyboardInterrupt` |

Plus the reliability bugs found earlier (breaker/abort and outcome-store errors pushing the rest of a run
to the DLQ, the start-of-run peek using up receives, recovery files blocking normal runs).

**Important limit:** processing a message needs the source's detail fetch and mapping, so a listener in
a sibling repo would still run *this* Python package. That is fine and realistic: install the package
and run an entry point. A source-free listener would require the daemon to send finished records, a
bigger redesign not recommended now.

### Proposed

- **Each source has its own listener:** `sources/<name>/listener.py` with `BaankNetListener(BaseListener)`
  and `C1Listener(BaseListener)`, each running as its own process on its own queue.
- **The shared consumer code lives in one `scrapers/listener/` folder:** today's `scrapers/workers/`,
  plus the generic parts of `baank_net/worker.py` and `open_worker_session`, behind `BaseListener`.
- **The queue (`scrapers/workqueue/`) stays shared code:** the daemon (producer) uses it too.
- **Entry points:** `run.py <source> listener`. `run.py <source> worker` stays as an alias, so the
  supervisor and the VM need no change. Add an installable `auctra-listener --source <name>` script for
  running from a sibling repo.
- A small `ListenerSettings` (queue, API, timeouts), so it doesn't need daemon or source settings.
- The processor gets a real interface (no private reach-ins, no runtime method swaps); one shutdown flag.
- Message contract: add `source` and an optional `cursor`, bump `schemaVersion` to 2, keep reading v1;
  publish the JSON schema under `contracts/`.

---

## 5. Proposed directory structure

Only moves and deletions. The base classes and `listener/` are built from code that exists today
(mostly inside `baank_net/`); nothing new is invented.

```
auctra-scrapers/
  run.py                       unchanged CLI: run.py <source> run|daemon|worker, run.py scrapers
  config/                      settings.py, scrapers.yaml
  contracts/ingestion/v1/      pin (+ work-item.schema.json)
  ingestion/                   contract code: envelope, hashes, identity, serializer, validation
  services/auctra_api/         API client + asset uploader (moved from ingestion/assets/)
  models/                      AuctionRecord
  utils/                       one HTTP + retry stack, rate limiter, locks, dates, indian_states
  scrapers/
    base/
      scraper.py               BaseScraper, DiscoveryPage, Skip
      daemon.py                BaseDaemon (was base/daemon.py + generic baank_net/daemon.py, run/*)
      run_command.py           one-shot local run for any source (was baank_net/run/command.py)
      exceptions.py  exit_codes.py  runtime_config.py
    listener/                  BaseListener + its parts (was scrapers/workers + generic baank_net/worker.py)
      listener.py  session.py  registry.py  processor.py  loop.py
      failure_policy.py  stores.py  recovery.py  types.py
    crawl/  handoff/  sinks/   unchanged
    workqueue/                 SQS queue + work item (shared by daemons and listeners)
    supervisor/                one source failing no longer stops the others
    registry.py  dispatch.py
    sources/
      baank_net/               scraper.py (BaankNetScraper(BaseScraper), ~200 lines),
                               daemon.py (BaankNetDaemon), listener.py (BaankNetListener),
                               request_builder, discovery/, mapping/, detail_fetch,
                               detail_enrichment, asset_kind, urls, config
      c1_bankeauction/         scraper.py (C1Scraper(BaseScraper)), daemon.py (C1Daemon),
                               listener.py (C1Listener), listing, paging, price_split, detail,
                               mapping, address, area, documents, assets, urls, config
  tests/
    support/                   in-memory queue, fakes (moved out of production code)
    conformance/               one suite run against every source
  tools/                       checkpoints CLI, sample/inspect scripts
```

---

## 6. Refactoring plan

Each step is one reviewable commit, keeps the full test suite green, and changes no behaviour unless
the step says so. BaankNet's tests stay as they are apart from import paths.

| # | Step | Behaviour change |
|---|---|---|
| 0 | **Baseline.** Regenerate the contract pin from `auctra-api@9298829` so the suite is fully green (today 12 fail on the pin). Split `requirements-dev.txt`; declare `referencing` | none |
| 1 | **Remove status-A dead code**; move test-only support to `tests/support/`; delete status-B code no workflow needs | none |
| 2 | **Small dedupes:** retryable set, header helpers, ISO parsing, exit codes, validators → `Field(gt=0)`, one shutdown flag (no `KeyboardInterrupt`) | shutdown no longer interrupts mid-write (intended) |
| 3 | **New `BaseScraper`** (section 3) with `fetch(pace=…)`; BaankNet and C1 subclass it; old `scrape/parse_response` path removed | none |
| 4 | **`BaseDaemon`:** move the generic daemon and run code out of `baank_net/` into `scrapers/base/`; add a small `BaankNetDaemon`. `BaankNetScraper` shrinks to site logic | none |
| 5 | **`BaseListener`:** move `workers/` + generic `baank_net/worker.py` into `scrapers/listener/`; add a small `BaankNetListener`; processor interface, `run.py <source> listener` (`worker` kept as alias), `auctra-listener` script | none |
| 6 | **Cursor:** checkpoint stores the source cursor; work item v2 (`source`, `cursor`), still reads v1 and old checkpoints. **Supervisor:** a failing source stops only itself | supervisor no longer stops healthy sources (intended) |
| 7 | **C1 as an independent source** (section 7): `C1Daemon`, `C1Listener`, HTTP sink, NIT upload, `scrapers.yaml`; delete C1's own runner | C1 becomes a service |
| 8 | **Docs:** README, runbooks, contract docs updated to the new layout | none |

Reliability bugs from the first review (dropped connection ✔ fixed; slow-request 409, DLQ flooding,
peek receives, recovery-file blocking, stale-page crawls, `start_page>1`, reserve price, CDN 403 hash
churn) are fixed as separate small commits, each with a test, alongside steps 2–6 where they touch the
same code.

---

## 7. C1: what is missing

Full detail in [c1_gaps.md](c1_gaps.md). C1's own tests: 185 pass.

**Done:** state-by-state discovery past the 1,000-row limit (price split, offset paging); detail parse
and mapping to `C1BANKEAUCTION:<event no>`; title, address word for word, district, PIN; area in
regional units; gold skipped; pacing 60 s / 10 s; safe NIT zip unpack; local one-shot run.

**Missing, in order:**

1. **Daemon + listener.** No schedule check, checkpoint/resume, queue, completion/stale rules or
   cancellation. A 10–11 h run is one process; a crash restarts from zero. → Its own `C1Daemon` and
   `C1Listener`, inheriting the base classes (steps 3–7 above).
2. **Cannot reach the API.** `c1_bankeauction/run.py:79` refuses `INGESTION_SINK=http` and passes no
   credential, so run start, batches, assets and complete can't happen.
3. **NIT upload not wired.** `assets.upload_assets` is only called from tests; batches carry zip URLs with
   no stored file.
4. **Enabling C1 in `scrapers.yaml` today would crash the supervisor** (no `daemon`/`worker` command), using
   up the restart budget and stopping BaankNet too. Don't enable it before step 7.
5. **API registration (data only):** create source `C1_BANKEAUCTION`, its scraper credential, and its
   schedule.
6. **Rollout:** one-off "by state vs whole site" check, a staging full run, runbook, end-to-end evidence.
   `C1_NEXT_STEPS_PLAN.md` is out of date (still lists state/address/title as not done).

**C1 bugs:**

| Severity | Bug |
|---|---|
| Medium | Auctions with no state are never found; the gap is only logged, and the run still reports complete |
| Medium | "Hit the cap" is detected by matching message text (`run.py:110,132`) |
| Medium | A brief NIT download failure drops the notice and changes the listing hash |
| Low–medium | Missing deadline on the detail page: the date-only fallback lands ~18 h early |
| Low | Malformed rows trigger a full second paging pass; PIN rule can match a price or survey number; zip total-size check trusts header sizes (~1.25 GB memory with a hostile zip) |

Confirmed correct: zip path safety, IST → UTC conversion, price split always terminates.

---

## Decisions needed

Decided (7 Nov): every source is independent and has its own scraper, daemon and listener, each
inheriting a base class. The shared code moves out of `baank_net/` into the base classes.

1. **"Listener" = the SQS worker?** Confirm, or say what else you meant.
2. **Order:** steps 0–8 as listed (C1 lands at step 7)?
