"""C1 listener: one queue message per auction; fetch its detail page, map it, store its
files and submit it to the Auctra API. The shared run_consumer moves the messages; this
module makes every decision.

Each record goes in its own batch, and a message is deleted only after the API accepted its
record, so no message ever waits on another. A per-run outcome file makes a redelivered
message harmless and drives run completion.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

from config.settings import Settings
from ingestion.assets import RecordAssetUploader
from ingestion.v1.envelope import build_batch_request, build_complete_request
from ingestion.v1.identity import resolve_listing_identity
from ingestion.v1.serializer import serialize_record
from ingestion.v1.validation import ContractValidator, validate_batch_request
from models.auction import AuctionSubmission
from scrapers.base.exceptions import FetchError, ScrapeError
from scrapers.base.exit_codes import CONFIG_FAILURE, RUNTIME_FAILURE, SUCCESS
from scrapers.sources.c1_bankeauction.assets import upload_assets
from scrapers.sources.c1_bankeauction.config import C1Config, load_c1_config
from scrapers.sources.c1_bankeauction.constants import SOURCE_NAME
from scrapers.sources.c1_bankeauction.documents import NoticeUnavailable
from scrapers.sources.c1_bankeauction.listing import ListingRow
from scrapers.sources.c1_bankeauction.mapping import MappingIssue, map_c1_auction
from scrapers.sources.c1_bankeauction.messages import (
    DiscoveryFinished,
    ListingMessage,
    MessageError,
    decode,
)
from scrapers.sources.c1_bankeauction.urls import canonical_detail_url
from scrapers.workqueue.consumer import ConsumerSettings, StopReason, run_consumer
from scrapers.workqueue.message import DeadLetter, Done, Message, Outcome, Retry
from services.auctra_api import AuctraApiError, IngestionService
from utils.file_lock import InterProcessFileLock
from utils.json_store import JsonFileStore
from utils.json_types import JsonObject
from utils.logger import get_logger
from utils.shutdown import ShutdownFlag

class TemporaryJournalError(AuctraApiError):
    retryable = True


SUBMITTED = "SUBMITTED"
SKIPPED = "SKIPPED"
FAILED = "FAILED"
TERMINAL_RUN_STATUSES = frozenset({"COMPLETED", "FAILED", "CANCELLED"})
DEVELOPMENT = "DEVELOPMENT"
NOTICE_MAX_ATTEMPTS = 5
MAX_RECEIVE_COUNT = 5


class TemporaryFailure(Exception):
    """Try this auction again later. breaker: counts towards pausing the listener."""

    def __init__(self, message: str, *, delay_seconds: int, breaker: bool = False) -> None:
        super().__init__(message)
        self.delay_seconds = delay_seconds
        self.breaker = breaker


def process_listing(
    scraper,
    row: ListingRow,
    *,
    uploader: RecordAssetUploader | None,
    logger: logging.Logger,
    skip_transient_notice_errors: bool = True,
) -> AuctionSubmission | MappingIssue:
    """Detail page → Auctra record (or a skip reason), with its files stored when an uploader
    is given. Raises TemporaryFailure when the auction should be tried again later."""
    try:
        detail = scraper.fetch_detail(row.product_id)
    except FetchError as exc:
        if exc.status_code in (404, 410):
            return MappingIssue(row.event_id, f"auction gone: detail page {exc.status_code}")
        if exc.status_code in (403, 429):
            raise TemporaryFailure(str(exc), delay_seconds=300, breaker=True) from exc
        raise TemporaryFailure(str(exc), delay_seconds=60) from exc
    if not detail.fields:
        raise TemporaryFailure(
            "detail page has no label/value fields (site format changed?)",
            delay_seconds=600,
            breaker=True,
        )
    if detail.event_id is None:
        return MappingIssue(row.event_id, "auction gone: blank detail page")

    source_url = canonical_detail_url(row.category, row.sub_category, row.city, row.product_id)
    mapped = map_c1_auction(row, detail, source_url=source_url)
    if isinstance(mapped, MappingIssue) or uploader is None:
        return mapped
    record_key = resolve_listing_identity(mapped).record_key
    try:
        return upload_assets(
            mapped,
            product_id=row.product_id,
            record_key=record_key,
            uploader=uploader,
            fetcher=scraper,
            logger=logger,
            skip_transient_notice_errors=skip_transient_notice_errors,
        )
    except NoticeUnavailable as exc:
        raise TemporaryFailure(str(exc), delay_seconds=300) from exc


class OutcomeStore:
    """One file per run: each auction's outcome, the batch in flight, and discovery's result."""

    def __init__(self, directory: Path) -> None:
        self._files = JsonFileStore(directory)

    def load(self, client_run_id: str, crawl_run_id: str) -> JsonObject:
        state = self._files.read(client_run_id)
        if state is None:
            state = {
                "clientRunId": client_run_id,
                "crawlRunId": crawl_run_id,
                "outcomes": {},
                "journal": None,
                "finished": None,
                "lastSequence": None,
                "lastProgressAt": None,
                "completed": False,
            }
        return state

    def save(self, state: JsonObject) -> None:
        self._files.write(state["clientRunId"], state)

    def open_runs(self) -> list[JsonObject]:
        runs = []
        for key in self._files.keys():
            state = self._files.read(key)
            if state is not None and not state.get("completed"):
                runs.append(state)
        return runs


@dataclass
class _Cached:
    status: str
    at: float


class C1Handler:
    def __init__(
        self,
        *,
        scraper,
        api: IngestionService,
        outcomes: OutcomeStore,
        validator: ContractValidator,
        uploader_factory: Callable[[str], RecordAssetUploader | None],
        logger: logging.Logger | None = None,
        now_fn: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
        monotonic: Callable[[], float] = time.monotonic,
        breaker_threshold: int = 10,
        breaker_pause_seconds: int = 1800,
        stuck_after: timedelta = timedelta(hours=6),
        run_status_ttl_seconds: float = 60.0,
    ) -> None:
        self._scraper = scraper
        self._api = api
        self._outcomes = outcomes
        self._validator = validator
        self._uploader_factory = uploader_factory
        self._logger = logger or get_logger(f"{SOURCE_NAME}.listener")
        self._now = now_fn
        self._monotonic = monotonic
        self._breaker_threshold = breaker_threshold
        self._breaker_pause = breaker_pause_seconds
        self._stuck_after = stuck_after
        self._status_ttl = run_status_ttl_seconds
        self._run_status: dict[str, _Cached] = {}
        self._breaker_failures = 0

    def handle(self, message: Message) -> Outcome:
        try:
            decoded = decode(message.body)
        except MessageError as exc:
            self._logger.error("Poison C1 message %s: %s", message.message_id, exc)
            return DeadLetter(reason="POISON", error_code="POISON_MESSAGE", detail=str(exc))

        try:
            if self._run_closed(decoded.crawl_run_id):
                self._logger.info("Dropping message for closed run %s", decoded.client_run_id)
                return Done()
            state = self._outcomes.load(decoded.client_run_id, decoded.crawl_run_id)
            if state["completed"]:
                return Done()
            if isinstance(decoded, DiscoveryFinished):
                return self._finished(state, decoded)
            return self._listing(state, decoded, message)
        except AuctraApiError as exc:
            self._logger.warning("Auctra API unavailable, retrying later: %s", exc)
            return Retry(delay_seconds=60)

    def on_idle(self) -> None:
        for state in self._outcomes.open_runs():
            try:
                self._try_complete(state)
            except AuctraApiError as exc:
                self._logger.warning("Completing run %s failed; will retry: %s", state["clientRunId"], exc)

    def on_stop(self, reason: StopReason) -> None:
        self._logger.info("C1 listener stopping (%s)", reason.value)

    def on_lost(self, messages: list[Message]) -> None:
        self._logger.warning("Lost %d in-flight C1 message(s); SQS will redeliver them", len(messages))

    def _run_closed(self, crawl_run_id: str) -> bool:
        cached = self._run_status.get(crawl_run_id)
        if cached is None or self._monotonic() - cached.at > self._status_ttl:
            status = self._api.get_run(crawl_run_id).status
            cached = self._run_status[crawl_run_id] = _Cached(status, self._monotonic())
        return cached.status in TERMINAL_RUN_STATUSES

    def _finished(self, state: JsonObject, finished: DiscoveryFinished) -> Outcome:
        state["finished"] = {
            "mode": finished.mode,
            "discoveredCount": finished.discovered_count,
            "discoveryComplete": finished.discovery_complete,
            "problems": finished.problems,
        }
        self._touch(state)
        self._outcomes.save(state)
        self._try_complete(state)
        return Done()

    def _listing(self, state: JsonObject, message: ListingMessage, raw: Message) -> Outcome:
        self._resolve_journal(state)
        row = message.row
        if row.event_id in state["outcomes"]:
            return Done()

        uploader = self._uploader_factory(message.crawl_run_id)
        try:
            result = process_listing(
                self._scraper,
                row,
                uploader=uploader,
                logger=self._logger,
                skip_transient_notice_errors=raw.receive_count >= NOTICE_MAX_ATTEMPTS,
            )
        except TemporaryFailure as exc:
            return self._retry(exc)
        except ScrapeError as exc:
            return self._retry(TemporaryFailure(str(exc), delay_seconds=60))
        self._breaker_failures = 0

        if isinstance(result, MappingIssue):
            self._logger.info("Skipped event %s: %s", row.event_id, result.reason)
            return self._decide(state, row.event_id, SKIPPED, result.reason)

        try:
            wire = serialize_record(
                result,
                observed_at=self._now(),
                image_ids=result.image_document_ids(),
                lenient=True,
            )
        except ValueError as exc:
            return self._decide(state, row.event_id, SKIPPED, f"contract: {exc}")
        return self._deliver(state, row.event_id, wire)

    def _retry(self, failure: TemporaryFailure) -> Outcome:
        if not failure.breaker:
            self._logger.warning("Retrying later: %s", failure)
            return Retry(delay_seconds=failure.delay_seconds)
        self._breaker_failures += 1
        if self._breaker_failures >= self._breaker_threshold:
            self._logger.error(
                "C1 site keeps refusing or changed format (%d in a row); pausing %ss: %s",
                self._breaker_failures,
                self._breaker_pause,
                failure,
            )
            self._breaker_failures = 0
            return Retry(delay_seconds=failure.delay_seconds, pause_seconds=self._breaker_pause)
        return Retry(delay_seconds=failure.delay_seconds)

    def _deliver(self, state: JsonObject, event_no: str, wire: JsonObject) -> Outcome:
        if state["lastSequence"] is None:
            state["lastSequence"] = self._api.get_run(state["crawlRunId"]).last_accepted_sequence
        sequence = state["lastSequence"] + 1
        batch_id = f"{state['clientRunId']}:{sequence:04d}"
        batch = build_batch_request(batch_id=batch_id, sequence=sequence, records=[wire])
        try:
            validate_batch_request(batch, validator=self._validator)
        except ValueError as exc:
            return self._decide(state, event_no, SKIPPED, f"contract: {exc}")

        state["journal"] = {"eventNo": event_no, "sequence": sequence, "batchId": batch_id, "batch": batch}
        self._outcomes.save(state)
        return self._post_journal(state)

    def _post_journal(self, state: JsonObject) -> Outcome:
        journal = state["journal"]
        try:
            self._api.submit_batch(
                state["crawlRunId"], journal["batch"], idempotency_key=journal["batchId"]
            )
        except AuctraApiError as exc:
            if exc.retryable:
                self._logger.warning("Batch %s not accepted yet, retrying: %s", journal["batchId"], exc)
                return Retry(delay_seconds=60)
            state["journal"] = None
            self._decide(state, journal["eventNo"], FAILED, f"rejected by the API: {exc}")
            return DeadLetter(reason="API_REJECTED", error_code=type(exc).__name__, detail=str(exc))
        state["journal"] = None
        state["lastSequence"] = journal["sequence"]
        return self._decide(state, journal["eventNo"], SUBMITTED, None)

    def _resolve_journal(self, state: JsonObject) -> None:
        """A batch posted before a crash is re-posted with the same id (the API replays it)."""
        if state["journal"] is None:
            return
        outcome = self._post_journal(state)
        if not isinstance(outcome, (Done, DeadLetter)):
            raise TemporaryJournalError("earlier batch still not accepted")

    def _decide(self, state: JsonObject, event_no: str, status: str, reason: str | None) -> Outcome:
        state["outcomes"][event_no] = {"status": status, "reason": reason}
        self._touch(state)
        self._outcomes.save(state)
        self._try_complete(state)
        return Done()

    def _touch(self, state: JsonObject) -> None:
        state["lastProgressAt"] = self._now().isoformat()

    def _try_complete(self, state: JsonObject) -> None:
        finished = state.get("finished")
        if state["completed"] or finished is None or state["journal"] is not None:
            return
        outcomes = state["outcomes"]
        missing = finished["discoveredCount"] - len(outcomes)
        stuck = False
        if missing > 0:
            last = state.get("lastProgressAt")
            last_at = datetime.fromisoformat(last) if last else None
            if last_at is None or self._now() - last_at < self._stuck_after:
                return
            stuck = True
        counts = {status: 0 for status in (SUBMITTED, SKIPPED, FAILED)}
        for outcome in outcomes.values():
            counts[outcome["status"]] += 1
        is_complete = (
            finished["discoveryComplete"]
            and counts[FAILED] == 0
            and not stuck
            and finished["mode"] != DEVELOPMENT
        )
        if state["lastSequence"] is None:
            state["lastSequence"] = self._api.get_run(state["crawlRunId"]).last_accepted_sequence
        self._api.complete_run(
            state["crawlRunId"],
            build_complete_request(
                ended_at=self._now(),
                last_sequence=state["lastSequence"],
                discovered_count=finished["discoveredCount"],
                submitted_record_count=counts[SUBMITTED],
                locally_rejected_count=counts[SKIPPED],
                is_complete=is_complete,
            ),
            idempotency_key=f"{state['clientRunId']}:complete",
        )
        state["completed"] = True
        self._outcomes.save(state)
        self._run_status.pop(state["crawlRunId"], None)
        self._logger.info(
            "C1 run %s completed: submitted=%d skipped=%d failed=%d missing=%d isComplete=%s",
            state["clientRunId"],
            counts[SUBMITTED],
            counts[SKIPPED],
            counts[FAILED],
            max(missing, 0),
            is_complete,
        )


def listener_dir(config: C1Config) -> Path:
    return Path(config.output_dir) / "listener"


def main() -> int:
    from scrapers.sources.c1_bankeauction.daemon import build_queue, build_service, preflight
    from scrapers.sources.c1_bankeauction.scraper import C1Scraper

    logger = get_logger(f"{SOURCE_NAME}.listener")
    settings = Settings()
    config = load_c1_config(settings)
    try:
        credential = preflight(settings)
        api = build_service(settings, credential)
        queue = build_queue(settings, config)
    except Exception as exc:
        logger.error("C1 listener preflight failed: %s", exc)
        return CONFIG_FAILURE

    directory = listener_dir(config)
    directory.mkdir(parents=True, exist_ok=True)
    lock = InterProcessFileLock(directory / ".listener.lock", timeout_seconds=1.0)
    try:
        lock.acquire()
    except TimeoutError:
        logger.error("Another C1 listener is already running on this host")
        return CONFIG_FAILURE

    try:
        shutdown = ShutdownFlag().install()
        scraper = C1Scraper(settings, source_config=config)
        scraper.rate_limit_should_stop = lambda: shutdown.requested
        handler = C1Handler(
            scraper=scraper,
            api=api,
            outcomes=OutcomeStore(directory),
            validator=settings.contract_validator(),
            uploader_factory=lambda crawl_run_id: RecordAssetUploader(
                api, crawl_run_id, download_timeout=settings.http_timeout, logger=logger
            ),
            logger=logger,
        )
        logger.info("C1 listener started (queue=%s)", config.sqs_queue_name)
        reason = run_consumer(
            queue,
            handler,
            settings=ConsumerSettings(
                max_messages=1,
                wait_time_seconds=settings.sqs_wait_time_seconds,
                visibility_timeout_seconds=settings.sqs_visibility_timeout_seconds,
                heartbeat_interval_seconds=settings.sqs_heartbeat_interval_seconds,
                max_receive_count=MAX_RECEIVE_COUNT,
            ),
            shutdown=shutdown,
            logger=logger,
        )
    finally:
        lock.release()
    logger.info("C1 listener stopped (%s)", reason.value)
    return SUCCESS if reason in (StopReason.SHUTDOWN, StopReason.IDLE) else RUNTIME_FAILURE
