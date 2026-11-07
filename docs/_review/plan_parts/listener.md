# Plan part: listener black box + per-source listeners

Repo `auctra-scrapers` @ `5792a6b`. Read-only research. Agreed design (option 3): a shared
**black box that only moves messages**, and a **per-source `listener.py` that makes every decision**.

Today's code read for this: `scrapers/workers/*`, `scrapers/workqueue/*`,
`sources/baank_net/worker.py`, `BaankNetScraper.open_worker_session` (`scraper.py:573-644`),
`run/lifecycle.py` (one-shot drain), tests in `tests/scrapers/workers` and `tests/scrapers/workqueue`
(~3.6k lines).

---

## 1. The black box

### 1.1 Where it lives and what it may import

`scrapers/workqueue/` (keep the existing folder; no new top-level package):

| File | Contents |
|---|---|
| `consumer.py` | `run_consumer`, `ConsumerSettings`, `ConsumerResult` |
| `message.py` | `Message`, outcomes `Done` / `Retry` / `DeadLetter` / `Hold` |
| `queue.py` | `MessageQueue` protocol (the port) |
| `sqs.py` | `SqsQueue` (the only real implementation) |
| `shutdown.py` | `Shutdown` flag (moved from `workers/shutdown.py`, no `KeyboardInterrupt`) |
| `backoff.py` | `backoff_delay(receive_count, base, max)` helper for handlers |
| `errors.py` | `QueueError`, `TransientQueueError`, `PersistentQueueError` |

**Import rule (enforced by a test):** files in `scrapers/workqueue/` import only the standard library
and `boto3`/`botocore`. Today they import `config.settings.Settings` (`sqs.py`, `factory.py`),
`scrapers.base.exceptions.ScrapeError` (`errors.py`), `utils.identifiers`, `utils.logger`,
`PropertyWorkItem`. All of those go. That is what makes it a real black box and keeps the door open
to moving it to another repo later without changes (not planned now).

### 1.2 Types

```python
@dataclass(frozen=True)
class Message:
    message_id: str            # SQS MessageId, stable across redeliveries
    body: str                  # raw text; parsing is the handler's job
    receive_count: int         # ApproximateReceiveCount
    sent_at: datetime | None   # SentTimestamp
    is_last_attempt: bool      # receive_count >= settings.max_receive_count (if configured)
    def settle(self, outcome: Done | Retry | DeadLetter) -> None: ...
        # only for messages the handler returned Hold for; thread-safe;
        # a second call is ignored and logged

@dataclass(frozen=True) class Done: ...
@dataclass(frozen=True) class Retry:
    delay_seconds: int                 # message becomes visible again after this
    pause_seconds: int = 0             # optional: stop receiving for this long (outages)
@dataclass(frozen=True) class DeadLetter:
    reason: str                        # e.g. "UNMAPPABLE_RECORD"
    error_code: str
    detail: str = ""
@dataclass(frozen=True) class Hold: ... # "I'll settle it later" (record waiting in a batch)

Outcome = Done | Retry | DeadLetter | Hold


class Handler(Protocol):
    def handle(self, message: Message) -> Outcome: ...
    def on_idle(self) -> None: ...                  # after an empty receive (flush aged batches, complete runs)
    def on_stop(self, reason: StopReason) -> None: ...  # before the box releases held messages
    def on_lost(self, messages: list[Message]) -> None: ...  # ownership of these can't be guaranteed


@dataclass(frozen=True)
class ConsumerSettings:
    max_messages: int = 1                 # 1..10 per receive
    wait_time_seconds: int = 10           # long poll
    visibility_timeout_seconds: int = 120
    heartbeat_interval_seconds: int = 30
    heartbeat_max_failures: int = 3       # validated: interval * failures < visibility
    receive_backoff_max_seconds: float = 60.0
    error_release_delay_seconds: int = 30 # used only when handle() raises
    stop_timeout_seconds: int = 60        # time on_stop gets before held messages are released
    stop_when_idle_after: int | None = None  # N empty receives in a row -> return (one-shot runs)
    max_receive_count: int | None = None  # the queue's redrive maxReceiveCount, for is_last_attempt
    concurrency: int = 1                  # >1 runs handle() on a thread pool; handler must be thread-safe


class StopReason(Enum): SHUTDOWN, IDLE, OWNERSHIP_LOST, QUEUE_FAILED

def run_consumer(queue: MessageQueue, handler: Handler, *, settings: ConsumerSettings,
                 shutdown: Shutdown, logger: logging.Logger) -> StopReason: ...
```

```python
class MessageQueue(Protocol):                 # implemented by SqsQueue, and a fake in tests/support
    def send_many(self, bodies: list[str]) -> None            # producer side; batches of 10, retries
    def receive(self, *, max_messages: int, wait_seconds: int, visibility_seconds: int) -> list[RawMessage]
    def delete(self, receipt_handles: list[str]) -> None       # stale handles are ignored
    def change_visibility(self, receipt_handle: str, seconds: int) -> None
    def extend_visibility(self, receipt_handles: list[str], seconds: int) -> list[str]  # returns failed handles
    def send_dead_letter(self, body: str) -> None
    def receive_dead_letter(self, *, max_messages: int, visibility_seconds: int) -> list[RawMessage]
    def delete_dead_letter(self, receipt_handles: list[str]) -> None
    def depth(self) -> QueueDepth                              # visible, in_flight (approximate)
```

`SqsQueue` is built from an explicit `SqsConfig(queue_name, region, endpoint_url, credentials…)` or a
boto3 client, never from `Settings`. Each source's `listener.py`/`daemon.py` builds it from its own
settings.

### 1.3 What the box does, step by step

```
loop until shutdown / stop condition:
  if paused: wait (checking shutdown)
  receive up to max_messages (long poll, explicit visibility timeout)
    transient queue error -> backoff with jitter, retry; persistent -> return QUEUE_FAILED
  empty -> handler.on_idle(); count empty streak (stop_when_idle_after -> return IDLE)
  for each message: start heartbeat for it immediately (also covers messages waiting their turn)
  for each message: outcome = handler.handle(message)
       Done        -> delete, stop heartbeat
       Retry(d,p)  -> change_visibility(d), stop heartbeat; pause receiving p seconds
       DeadLetter  -> send DLQ envelope, then delete, stop heartbeat (delete only after DLQ send succeeded)
       Hold        -> keep heartbeating until message.settle(...) is called
       exception   -> change_visibility(error_release_delay), stop heartbeat, log
heartbeat thread, every interval: extend visibility of all unsettled messages
  per-handle failure (stale receipt) -> stop tracking that message, handler.on_lost([msg])
  whole call fails heartbeat_max_failures times -> handler.on_lost(all unsettled), return OWNERSHIP_LOST
on stop: stop receiving; handler.on_stop(reason) (bounded by stop_timeout); release every
         still-unsettled message (visibility 0); stop heartbeat
```

DLQ envelope (built by the box; same fields as today's `publish_dead_letter`, `sqs.py:281`):
`{schemaVersion, failedAt, reason, errorCode, errorMessage, receiveCount, messageId, originalMessage}`.
`clientRunId` is no longer known to the box; the handler can put it in `detail`, and today's
`extract_dlq_identity` already reads it from `originalMessage`.

### 1.4 Guarantees

- **At-least-once.** A message is deleted only after the handler says `Done` (or after a successful DLQ
  send for `DeadLetter`). A crash anywhere means redelivery. Handlers must be idempotent.
- **No ordering.** Standard SQS; messages can arrive in any order and more than once.
- **Every received, unsettled message is heartbeated**, including ones received in the same batch that
  are still waiting their turn and held ones. Heartbeat stops the moment a message is settled.
- **Settle is exactly-once per receive:** the first settle wins; later ones are ignored and logged.
- **Graceful stop never interrupts handler code mid-line** (no `KeyboardInterrupt`).
- **concurrency=1 (default): `handle()` calls are serial** on one thread. `settle()` and heartbeat run
  on other threads; the box synchronises them.

### 1.5 What it explicitly does not do

No run/session state, no batching, no API calls, no message parsing or schema checks, no
retry counting or giving up (except the documented `error_release_delay` when `handle()` raises),
no circuit breakers, no completion logic, no checkpoints or files, no metrics beyond logging (handlers
record their own), no knowledge of sources, runs or `clientRunId`.

### 1.6 Deferred acknowledgement: why `Hold`

Today a processed message is **not deleted until the batch containing its record is accepted by the
API**: `handle_message` parks a `MessageLease` in `pending_leases` with stage `PENDING_BATCH`
(`message_handler.py:331-338`); `complete_batch` resolves it to COMPLETE (delete) only after the
batch is accepted and outcomes are flushed (`message_handler.py:97-171`). If the process dies before
that, SQS redelivers and nothing is lost. The box must keep this.

| Option | How | Trade-off |
|---|---|---|
| **A. `Hold` + `message.settle()`** (chosen) | Handler returns `Hold`, keeps the `Message` with its pending record, and calls `settle(Done())` after the batch is accepted (or `settle(Retry…)` if the batch fails) | Box stays decision-free; matches today's lease model one-to-one; standard "manual ack" (Spring `Acknowledgment`, Kafka manual commit, Celery `acks_late`). Handler must settle every held message eventually; the box releases unsettled ones on stop |
| B. `handle_batch(messages) -> outcomes` | Box collects N messages, handler returns one outcome each | The box would have to decide batch size and age, which is policy; batching by record count and age across receives doesn't map to a receive batch; skipped records make sizes uneven |
| C. Delete immediately, keep records in a local journal | | Loses SQS as the safety net; needs local durable state, breaks multi-listener scaling |

SQS limit: a message can't stay in flight longer than 12 hours from its first receive. With
`ingestion_batch_max_wait_seconds=120` a held message waits minutes at most; the box logs a warning if
a message is held longer than `visibility_timeout_seconds * 10`.

---

## 2. Mapping: every current piece to its new home

Legend: **Box** = `scrapers/workqueue/` black box. **BN** = `sources/baank_net/listener/` (BaankNet's own
listener: handler, run session, batching, failure rules, completion). **BN-msg** =
`sources/baank_net/messages.py`. **Helper** = shared library outside the box (`utils/`,
`ingestion/`, `services/`). **Test** = `tests/support/`. **Delete**.

### `scrapers/workqueue/`

| Current | Line | Goes to | Note |
|---|---|---|---|
| `PropertyWorkQueue` protocol | base.py:8 | Box `MessageQueue` | strings in/out; `enqueue_many(items)` becomes `send_many(bodies)` |
| `…dead_letter()` (protocol + impls) | base.py:28, sqs.py:304, in_memory.py:104 | Delete | test-only |
| `…pending_count` / `not_visible_count` / `depth_snapshot` | base.py:43-47, sqs.py:356-397 | Box `depth()` | one call instead of three |
| `…peek_foreign_client_run_ids` | base.py:49, sqs.py:399 | Delete | burns receive counts (edge case 3.17); replaced by a `depth()` check in the daemon |
| `SqsPropertyWorkQueue` | sqs.py:53 | Box `SqsQueue` | takes `SqsConfig`, not `Settings` |
| `_to_received_items` (parses body) | sqs.py:183 | Box (no parsing) + BN-msg (parsing) | |
| `receive` | sqs.py:211 | Box | honours `max_messages` |
| `delete`, `delete_dead_letter` | sqs.py:224, 334 | Box | |
| `release` | sqs.py:250 | Box `change_visibility` | map botocore errors (today raw) |
| `heartbeat` | sqs.py:257 | Box `extend_visibility` | return failed handles instead of raising on the first one (edge case 3.6) |
| `publish_dead_letter` | sqs.py:281 | Box `send_dead_letter` + envelope in consumer | |
| `receive_dead_letter` | sqs.py:320 | Box | add explicit visibility timeout (edge case 3.15) |
| `enqueue_many`, `_send_batch_with_retry`, `_sleep_before_enqueue_retry` | sqs.py:105-181 | Box `send_many` | body serialisation moves to BN-msg |
| `create_sqs_client(settings)` | sqs.py:38 | Box `SqsQueue.from_config` | |
| `_map_sqs_error` | sqs.py:42 | Box | applied to every call, not just receive |
| `create_property_work_queue(settings)` | factory.py:8 | BN (and C1) wiring | builds `SqsConfig` from settings |
| `PropertyWorkItem`, `parse_message_body`, `CURRENT_SCHEMA_VERSION` | models.py:15, 127 | BN-msg | per-source message format |
| `ReceivedWorkItem` | models.py:120 | Box `Message` (no parsed `item`) | |
| `original_message_payload` | models.py:138 | Box (DLQ envelope) | |
| `VisibilityHeartbeat` | heartbeat.py:32 | Box internal | per-handle failures |
| `WorkerControl` | heartbeat.py:14 | Box internal (`OWNERSHIP_LOST`) | today two instances exist (`processor.py:106` and the worker's); one remains |
| `MessageLease`, `LeaseResolution`, `ReceiptStage`, `ReceiptOwnershipTracker`, `OwnershipUncertainError` | lease.py | Box internal (settle state) | ~230 lines become a small held-set; `PENDING_BATCH` = `Hold` |
| `release_delay_seconds` | backoff.py:4 | Box `backoff_delay` (exported helper) | |
| `WorkQueueError` + subclasses (extend `ScrapeError`) | errors.py | Box errors (extend `Exception`) | removes the `scrapers.base` dependency |
| `InMemoryPropertyWorkQueue` | in_memory.py:26 | Test `FakeQueue` | issue a **new receipt handle per receive** like SQS (today reuses one) |

### `scrapers/workers/`

| Current | Line | Goes to | Note |
|---|---|---|---|
| `PropertyWorkerLoop.run_forever` | loop.py:53 | Box `run_consumer` | receive, backoff, idle, stop hooks |
| `_verify_receipt_dispositions` | loop.py:157 | Box | "unsettled after handle()" = release |
| `ShutdownSignal` | shutdown.py:9 | Box `Shutdown` | no `KeyboardInterrupt` (`shutdown.py:28`) |
| `drain_until_idle` | drain.py:20 | Box `run_consumer(stop_when_idle_after=N)` | used by the one-shot run (`run/lifecycle.py:117,225,284`) |
| `drain_final` | drain.py:115 | BN | polls `queue.depth()` |
| `release_remaining_in_receive_batch` | drain.py:138 | Box (release unsettled on stop) | |
| `PropertyWorkQueueProcessor` + `WorkQueueDrainState` | processor.py:58,69 | BN `RunProcessor` | real methods instead of private fields read by free functions |
| `processor._handle_message`, `_flush_due_batches`, `_release_remaining_in_receive_batch`, `assert_queue_available_for_run` | processor.py:153,216,242,260 | Delete | unused (dead_code.md) |
| `assert_no_foreign_run_messages` | processor.py:42 | Delete | replaced by depth check |
| `dead_letter_received_message`, `dead_letter_poison_message` | processor.py:273,318 | Delete | box handles `DeadLetter` |
| `process_one`, `handle_message`, `submit_pending`, `flush_due_batches`, `complete_batch` | message_handler.py:47,174,426,393,97 | BN | become `RunProcessor` methods |
| `resolve_failure`, `resolve_permanent`, `notify_run_failure` | message_handler.py:460,681,736 | BN | return outcomes instead of touching the queue |
| `dispose_terminal_failure`, `handle_disposition_failure` | message_handler.py:611,578 | BN (record outcome) + Box (DLQ send/delete order) | |
| `validate_identity`, `extract_dlq_identity` | message_handler.py:534,554 | BN | |
| `apply_resolution`, `abandon_pending_leases`, `resolve_unresolved_leases`, `in_flight_remove`, `check_worker_control` | message_handler.py:755-791,387 | Box settle semantics / BN small helpers | |
| `listing_from_message` | message_handler.py:792 | BN-msg | |
| `WorkerRunSession` | session.py:47 | BN `RunSession` | no `__post_init__`/`bind_control` monkey-patching (`session.py:73,86`) |
| `WorkerSessionRegistry` | session.py:524 | BN `sessions.py` | split out of session.py |
| `reconcile_verified_dead_letters` | session.py:371 | BN | fixed per edge case 3.15 |
| `build_handoff` | session.py:827 | BN | |
| `classify_work_failure` + `parse_poison_body` | failure_policy.py:56,183 | BN | typed exceptions instead of message-text matching (`:160-180`) |
| `RunOutcomeStore`, `OutcomeStoreError` | stores.py | BN (uses Helper `JsonFileStore`) | `write_marker`, `accepted_count` test-only: delete |
| `recovery_evidence` | recovery.py:10 | BN | |
| `RunFailureContext`, `PendingLease` | types.py | BN | `PendingLease` keeps the held `Message` instead of a lease |

### `sources/baank_net/`

| Current | Line | Goes to | Note |
|---|---|---|---|
| `run_worker`, `_run_worker_loop` | worker.py:32,54 | BN `listener.py main()` | build `SqsQueue`, handler, `run_consumer` (~40 lines) |
| `_dispatch_batch` | worker.py:289 | BN `Handler.handle` | one message at a time; no `session.processor._ownership_tracker = tracker` swap (`worker.py:383`) |
| `_cleanup_receipt_on_failure` | worker.py:240 | Box (exception → release) + `Hold` semantics | |
| `_retry_session_start`, `_is_retryable_session_start_error`, `_session_start_failure_reason`, `_is_missing_checkpoint_error`, `_iter_exception_chain` | worker.py:163-238 | BN | typed `NoCheckpointError` instead of text matching |
| `BaankNetScraper.open_worker_session` | scraper.py:573 | BN `RunSession.open(...)` | the scraper keeps only `process_listing` |

---

## 3. Edge cases

"Today" is verified in code; "Target" is the behaviour after the change. Items marked ✱ are behaviour
changes (bug fixes) that need a test and a line in the changelog.

| # | Case | Today | Target |
|---|---|---|---|
| 3.1 | Unparseable body | `item=None` → poison → DLQ (`worker.py:314`) | Handler can't parse → `DeadLetter("POISON_MESSAGE")`. Same result |
| 3.2 | Unknown `schemaVersion` | parse fails → poison → DLQ (`models.py:47`) | ✱ Version **newer** than the listener knows → `Retry(delay=visibility)`, so a rolling deploy (new daemon, old listener) doesn't dead-letter a whole run; older/invalid → `DeadLetter` |
| 3.3 | Message for a run with no checkpoint | session start fails → DLQ `NO_CHECKPOINT` (`worker.py:205`) | Same, via typed `NoCheckpointError` |
| 3.4 | Message for a cancelled run | deleted (`worker.py:324`, `session.py:110`, `message_handler.py:65,240,257`: five checks) | `Done`, checked once per message in BN |
| 3.5 | Message for a completed run (late redelivery) | attach doesn't check status (`run/identity.py:105`); outcome store usually says processed → delete; otherwise a batch POST hits `RUN_STATE_CONFLICT` → ABORT_RUN | ✱ BN checks checkpoint status `completed` first → `Done` |
| 3.6 | Duplicate delivery | processed store / in-flight set / pending record keys → delete | Same (BN). With `Message.message_id` also usable as a dedupe key |
| 3.7 | Visibility would expire mid-processing | heartbeat every 30 s extends to 120 s | Same; the box also heartbeats messages still waiting in the receive batch (today via `on_receipt` hook) |
| 3.8 | Heartbeat: one stale receipt | first failed entry raises → whole tick fails (`sqs.py:274-279`); 3 ticks → shutdown | ✱ Per-handle: only that message is dropped and passed to `on_lost`; others continue |
| 3.9 | Heartbeat: SQS unreachable | 3 failed ticks → ownership uncertain → stop, evidence written (`session.py:562`) | Same: `on_lost(all)` → BN writes evidence → `OWNERSHIP_LOST` |
| 3.10 | API 401/403 (key revoked/rotated) | ABORT_RUN: report failure, release delay 0, raise; flag `aborted_run` never read; next message repeats → every message reports failure and cycles to DLQ in seconds | ✱ BN reports the failure **once**, marks the run aborted, returns `Retry(delay=max_backoff, pause_seconds=900)` for this message; while paused nothing is received, so receive counts don't burn. Operator fixes the key; processing resumes |
| 3.11 | `RUN_NOT_FOUND` / `RUN_STATE_CONFLICT` | same as 3.10 | ✱ Run is gone/closed on the server → BN marks it aborted, reports once, returns `Done` for its remaining messages (recorded as failed) |
| 3.12 | Site/API transient error | release with exponential backoff (30 s → 300 s) | Same, `Retry(backoff_delay(...))` |
| 3.13 | Circuit breaker trips (N transient or mapping failures in a row) | every later message released with delay 0 (`message_handler.py:76-82`) → DLQ flood within seconds | ✱ `Retry(delay=backoff, pause_seconds=cooldown)`; report once; after cooldown try one message (half-open); success closes the breaker |
| 3.14 | Outcome store error (local file) | release with visibility timeout on every message (`worker.py:345,395`) → DLQ after 5 cycles | ✱ Run blocked; `Retry(delay=600, pause_seconds=600)` and one error log per pause, so messages wait instead of being dead-lettered |
| 3.15 | DLQ reconcile | receives 10 DLQ messages without visibility timeout (hides other runs' entries for the default timeout), deletes this run's | ✱ Receive with `visibility_seconds=30`, release other runs' entries immediately, page through up to N×10; keep (don't delete) the DLQ entry, record it as reconciled in BN state instead |
| 3.16 | `maxReceiveCount=5` | 5 receives (~7.5 min of backoff) then SQS moves it silently; reconcile marks failed | ✱ `Message.is_last_attempt` lets BN dead-letter explicitly with its reason and record the outcome; pause (3.10, 3.13, 3.14) stops outages from burning attempts. Recommend `maxReceiveCount=10` in the README |
| 3.17 | Start-of-run peek | `receive(VisibilityTimeout=0)` counts as a real receive (`sqs.py:405`) | ✱ Delete; daemon checks `queue.depth()` (attributes only) before starting a run |
| 3.18 | `SQS_MAX_MESSAGES_PER_RECEIVE` ignored | hard-coded 1 (`loop.py:63`, `drain.py:52`) | ✱ Honoured; BN keeps 1 by default (pacing is the bottleneck) |
| 3.19 | Batch acknowledgement counts don't match | `ValueError` in `complete_batch` after checkpoint sequence and `commit_accepted` already ran; held messages never settled; run can never complete (`message_handler.py:104-108`) | ✱ Validate the ack **before** committing anything; treat as unconfirmed hand-off: park, replay with the same idempotency key; if still wrong, fail the run and settle held messages `Retry` |
| 3.20 | SIGTERM / Ctrl-C mid-batch | `KeyboardInterrupt` raised at any line (`shutdown.py:28`) | ✱ Flag only; box stops receiving, BN `on_stop` flushes pending batches within `stop_timeout_seconds`, box releases still-held messages |
| 3.21 | Idle: flush + complete run | `on_idle` reads queue depth (2 API calls) every empty receive, flushes, tries completion | Box calls `on_idle` after empty receives; BN decides; `depth()` is one call |
| 3.22 | Handler raises unexpectedly | loop logs "Unexpected batch handler failure", releases unaccounted receipts with delay 0 | Box releases with `error_release_delay_seconds` (default 30) so a crash-looping message doesn't spin |
| 3.23 | Held batch fails hand-off | leases kept, buffer parked, session reopened later | BN keeps holding; on replay success `settle(Done)`; on terminal failure `settle(Retry…)` |
| 3.24 | Several listeners on one queue | **unsafe today**: checkpoint, outcome store and recovery files are local; batch sequence numbers come from the local checkpoint, so two processes for the same run would reuse sequence numbers; completion accounting is in memory | Box supports N consumers. BN documents **one listener per source queue**; scaling is per source. Running N per source later needs run state off the local disk (server-side counts/sequence) — a BN change, not a box change |
| 3.25 | One-shot local run (daemon + drain in one process) | `processor.drain_until_idle` with its own heartbeat | Same `run_consumer` with `stop_when_idle_after=sqs_empty_receive_streak` |
| 3.26 | Messages from another run in the one-shot run | released with delay 0 (`message_handler.py:254`) → re-received immediately → DLQ | ✱ `Retry(delay=visibility_timeout)` and a warning; the pre-run depth check (3.17) makes it rare |

### Crash at each step (process killed, no cleanup)

| Killed after… | What happens on restart |
|---|---|
| receive, before processing | message reappears after the visibility timeout; processed normally |
| detail fetched / mapped, record in buffer (held) | reappears; fetched and mapped again (costs one paced request) |
| batch POSTed, response lost | batch buffer gone; sequence resumes from the checkpoint; the redelivered records go in a new batch. API rejects duplicate keys only **within** one batch (`auctra-api …/contracts/v1/batch.ts:95`), so this is accepted; the second observation should come out UNCHANGED (verify in API). Today's prepared-journal file instead blocks the run (first review, bug 7) |
| batch accepted, before outcomes flushed / messages deleted | same as above |
| outcomes flushed, before delete | redelivered → outcome store says processed → `Done` |
| DLQ send, before delete | redelivered → BN sees outcome `failed` → `Done` (today `dispose_terminal_failure:624`) |
| run-complete POSTed, response lost | session retries completion; API replays by idempotency key |

---

## 4. Tests

**Box (`tests/scrapers/workqueue/`, using `FakeQueue` with a new receipt per receive):**
1. `Done` deletes; `Retry` sets visibility to the delay; `DeadLetter` sends the envelope then deletes; DLQ send failure → message not deleted and released.
2. `Hold` keeps heartbeating until `settle`; second `settle` ignored; settle from another thread.
3. Exception in `handle` → released with `error_release_delay`; loop continues.
4. Heartbeat covers every received message including ones waiting in the same receive batch; stops on settle.
5. Stale receipt → only that message to `on_lost`; repeated whole-call failure → `OWNERSHIP_LOST`, `on_lost(all)`.
6. Shutdown: no new receives, `on_stop` called, held messages released; no `KeyboardInterrupt` anywhere.
7. `stop_when_idle_after` returns `IDLE` after N empty receives; `on_idle` called on each.
8. `pause_seconds` stops receiving for that long and respects shutdown while paused.
9. Transient receive errors back off with a cap; persistent → `QUEUE_FAILED`.
10. `max_messages` honoured; `is_last_attempt` computed from `max_receive_count`.
11. `concurrency=2`: two handles run in parallel; settle/heartbeat stay consistent.
12. Settings validation (`interval * failures < visibility`).
13. **Import rule:** no module in `scrapers/workqueue/` imports `config`, `scrapers.*` (outside workqueue), `utils`, `ingestion`, `services`.
14. `SqsQueue` against botocore Stubber: error mapping on every call, per-handle `extend_visibility` failures, DLQ receive visibility.

**BaankNet listener:** all of today's `tests/scrapers/workers/*` and `sources/baank_net/test_worker*.py`
keep passing (imports updated, plus adapting assertions from "lease resolved" to "outcome returned or
settled"). New tests, one per ✱ edge case: 3.2, 3.5, 3.8, 3.10, 3.11, 3.13, 3.14, 3.15, 3.16, 3.17, 3.19,
3.20, 3.26.

---

## 5. Order (each step green, BaankNet behaviour unchanged except ✱ items, each ✱ its own commit)

1. Build the box (`consumer.py`, `message.py`, `queue.py`, new `SqsQueue` surface, `Shutdown`) with its
   tests, next to the old code. Nothing uses it yet.
2. Move BaankNet's message format to `sources/baank_net/messages.py`; worker code to
   `sources/baank_net/listener/` (`handler.py`, `run_session.py`, `sessions.py`, `processor.py`,
   `failure_policy.py`, `outcome_store.py`), imports only.
3. Switch BaankNet's listener and one-shot drain to `run_consumer`; leases → `Hold`/`settle`. Old
   loop, lease, tracker and heartbeat code deleted. Full suite green.
4. ✱ fixes, one commit each, in this order: 3.20 (shutdown), 3.8, 3.17, 3.10/3.11, 3.13, 3.14, 3.19,
   3.16, 3.15, 3.2, 3.5, 3.26, 3.18.
5. C1's listener: its own handler on the same box with its own queue (separate plan part).
