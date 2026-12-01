from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from config.settings import Settings
from ingestion.assets import RecordAssetUploader
from ingestion.v1.envelope import build_batch_request, build_complete_request
from ingestion.v1.identity import resolve_listing_identity
from ingestion.v1.serializer import serialize_record
from scrapers.base.exit_codes import CONFIG_FAILURE, SUCCESS
from scrapers.sinks.factory import api_client_config
from scrapers.sources.bankauctions_in.config import load_bankauctions_config
from scrapers.sources.bankauctions_in.constants import SOURCE_NAME
from scrapers.sources.bankauctions_in.daemon import build_queue
from scrapers.sources.bankauctions_in.listing import save_one_view
from scrapers.sources.bankauctions_in.mapping import map_view
from scrapers.sources.bankauctions_in.scraper import BankAuctionsScraper
from scrapers.workqueue.consumer import ConsumerSettings, StopReason, run_consumer
from scrapers.workqueue.message import DeadLetter, Done, Message, Outcome, Retry
from services.auctra_api import AuctraApiError, IngestionService
from utils.json_store import JsonFileStore
from utils.json_types import JsonObject
from utils.logger import get_logger
from utils.shutdown import ShutdownFlag

SUBMITTED = "SUBMITTED"
FAILED = "FAILED"


class RunStore:
    # One file per crawl: which pages the backend already accepted, and the batch still in flight.

    def __init__(self, directory: Path) -> None:
        self._files = JsonFileStore(directory)

    def load(self, client_run_id: str, crawl_run_id: str, mode: str) -> JsonObject:
        state = self._files.read(client_run_id)
        if state is None:
            state = {
                "clientRunId": client_run_id,
                "crawlRunId": crawl_run_id,
                "mode": mode,
                "outcomes": {},
                "journal": None,
                "lastSequence": 0,
                "discovered": None,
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


class DetailHandler:
    # One queue message is one View page. The message is deleted only after the backend accepts it.

    def __init__(
        self,
        scraper: BankAuctionsScraper,
        api: IngestionService,
        details: Path,
        runs: RunStore,
        mode: str,
        download_timeout: float,
        logger,
    ) -> None:
        self._scraper = scraper
        self._api = api
        self._details = details
        self._runs = runs
        self._mode = mode
        self._download_timeout = download_timeout
        self._logger = logger

    def handle(self, message: Message) -> Outcome:
        try:
            body = json.loads(message.body)
        except json.JSONDecodeError:
            return DeadLetter(reason="bad message", error_code="BAD_MESSAGE")
        if not isinstance(body, dict):
            return DeadLetter(reason="bad message", error_code="BAD_MESSAGE")
        crawl_run_id = body.get("crawl_run_id")
        client_run_id = body.get("client_run_id")
        if not isinstance(crawl_run_id, str) or not crawl_run_id or not isinstance(client_run_id, str) or not client_run_id:
            return DeadLetter(reason="listing has no crawl run", error_code="NO_RUN")
        state = self._runs.load(client_run_id, crawl_run_id, self._mode)
        if state.get("completed"):
            return Done()
        if body.get("kind") == "discovery_finished":
            state["discovered"] = int(body.get("total") or 0)
            self._runs.save(state)
            self._logger.info("Discovery is done, total count is %s", state["discovered"])
            return self._finish_or_done(state)
        listing_id = body.get("listing_id")
        url = body.get("url")
        if not isinstance(url, str) or not url:
            return DeadLetter(reason="listing has no url", error_code="NO_URL")
        key = str(listing_id or url)
        waiting = self._flush(state, key)
        if waiting is not None:
            return waiting
        if _status(state, key) == SUBMITTED:
            return self._finish_or_done(state)
        try:
            self._logger.info("Fetching the detail page %s", url)
            html = self._scraper.fetch(urlsplit(url).path).text
        except Exception as exc:
            self._logger.warning("Detail page failed for %s: %s", url, exc)
            if message.is_last_attempt:
                return self._failed(state, key, "detail page failed", "FETCH_FAILED", str(exc))
            return Retry(delay_seconds=30)
        page = save_one_view(html, listing_id, url, self._details)
        if page is None:
            self._logger.warning("Detail page has no auction table: %s", url)
            if message.is_last_attempt:
                return self._failed(state, key, "no auction table", "NO_TABLE", url)
            return Retry(delay_seconds=30)
        self._logger.info("Saved the results in %s", self._details)
        try:
            wire = self._record(page, crawl_run_id)
        except ValueError as exc:
            return self._failed(state, key, "record was rejected", "BAD_RECORD", str(exc))
        except Exception as exc:
            self._logger.warning("Storing the files failed for %s: %s", url, exc)
            retryable = bool(getattr(exc, "retryable", True))
            if message.is_last_attempt or not retryable:
                return self._failed(state, key, "file upload failed", "UPLOAD_FAILED", str(exc))
            return Retry(delay_seconds=60)
        sequence = int(state["lastSequence"]) + 1
        batch_id = f"{client_run_id}:{sequence:06d}"
        state["journal"] = {
            "listingId": key,
            "sequence": sequence,
            "batchId": batch_id,
            "batch": build_batch_request(batch_id=batch_id, sequence=sequence, records=[wire]),
        }
        self._runs.save(state)
        waiting = self._flush(state, key)
        return waiting if waiting is not None else self._finish_or_done(state)

    def on_idle(self) -> None:
        for state in self._runs.open_runs():
            try:
                self._complete(state)
            except AuctraApiError as exc:
                self._logger.warning("Completing the run failed, will retry: %s", exc)

    def on_stop(self, reason: StopReason) -> None:
        self._logger.info("Listener stopped: %s", reason.value)

    def on_lost(self, messages: list[Message]) -> None:
        self._logger.warning("Lost %s queue messages", len(messages))

    def _record(self, page: dict, crawl_run_id: str) -> dict:
        auction = map_view(page)
        record_key = resolve_listing_identity(auction).record_key
        uploader = RecordAssetUploader(
            self._api,
            crawl_run_id,
            download_timeout=self._download_timeout,
            logger=self._logger,
        )
        auction = uploader.upload_record_assets(auction, record_key=record_key)
        return serialize_record(auction, observed_at=datetime.now(timezone.utc), lenient=True)

    def _flush(self, state: JsonObject, listing_id: str) -> Outcome | None:
        # Post the saved batch again after a crash. The same batch id is not a second property.
        journal = state.get("journal")
        if not isinstance(journal, dict):
            return None
        journal_id = str(journal.get("listingId") or "")
        try:
            accepted = self._api.submit_batch(
                state["crawlRunId"], journal["batch"], idempotency_key=journal["batchId"]
            )
        except AuctraApiError as exc:
            if exc.retryable:
                self._logger.warning("Batch %s was not accepted, retrying: %s", journal["batchId"], exc)
                return Retry(delay_seconds=60)
            self._logger.error("Batch %s was rejected: %s", journal["batchId"], exc)
            state["journal"] = None
            self._mark(state, journal_id, FAILED, str(exc))
            if journal_id == listing_id:
                return DeadLetter(reason="backend rejected the page", error_code="API_REJECTED", detail=str(exc))
            return None
        if accepted.invalid_count:
            self._logger.warning(
                "Backend accepted listing %s but marked it invalid", journal.get("listingId")
            )
        state["lastSequence"] = journal["sequence"]
        state["journal"] = None
        self._mark(state, str(journal.get("listingId") or ""), SUBMITTED, None)
        return None

    def _failed(self, state: JsonObject, listing_id: str, reason: str, error_code: str, detail: str) -> Outcome:
        self._mark(state, listing_id, FAILED, detail)
        return DeadLetter(reason=reason, error_code=error_code, detail=detail)

    def _mark(self, state: JsonObject, listing_id: str, status: str, reason: str | None) -> None:
        outcomes = state["outcomes"]
        if isinstance(outcomes, dict):
            outcomes[listing_id] = {"status": status, "reason": reason}
        self._runs.save(state)
        try:
            self._complete(state)
        except AuctraApiError as exc:
            self._logger.warning("Completing the run failed, will retry: %s", exc)

    def _finish_or_done(self, state: JsonObject) -> Outcome:
        try:
            self._complete(state)
        except AuctraApiError as exc:
            self._logger.warning("Completing the run failed, will retry: %s", exc)
            return Retry(delay_seconds=60)
        return Done()

    def _complete(self, state: JsonObject) -> None:
        # Close the run only after discovery has reported the total and every page has an outcome.
        discovered = state.get("discovered")
        outcomes = state.get("outcomes")
        if (
            state.get("completed")
            or state.get("journal") is not None
            or not isinstance(discovered, int)
            or not isinstance(outcomes, dict)
            or len(outcomes) < discovered
        ):
            return
        submitted = sum(1 for item in outcomes.values() if isinstance(item, dict) and item.get("status") == SUBMITTED)
        rejected = len(outcomes) - submitted
        self._api.complete_run(
            state["crawlRunId"],
            build_complete_request(
                ended_at=datetime.now(timezone.utc),
                last_sequence=int(state.get("lastSequence") or 0),
                discovered_count=discovered,
                submitted_record_count=submitted,
                locally_rejected_count=rejected,
                is_complete=state.get("mode") != "DEVELOPMENT" and rejected == 0,
            ),
            idempotency_key=f"{state['clientRunId']}:complete",
        )
        state["completed"] = True
        self._runs.save(state)
        self._logger.info(
            "Crawl run completed, submitted=%s rejected=%s", submitted, rejected
        )


def _status(state: JsonObject, listing_id: str) -> str | None:
    outcomes = state.get("outcomes")
    if not isinstance(outcomes, dict):
        return None
    item = outcomes.get(listing_id)
    if not isinstance(item, dict):
        return None
    status = item.get("status")
    return status if isinstance(status, str) else None


def main() -> int:
    logger = get_logger(f"{SOURCE_NAME}.listener")
    settings = Settings()
    config = load_bankauctions_config(settings)
    shutdown = ShutdownFlag().install()
    try:
        queue = build_queue(settings, config)
    except Exception as exc:
        logger.error("Queue setup failed: %s", exc)
        return CONFIG_FAILURE
    credential = settings.get_scraper_credential(SOURCE_NAME)
    if settings.ingestion_sink != "http" or not settings.auctra_api_base_url or not credential:
        logger.error("AUCTRA_API_BASE_URL and BANKAUCTIONS_IN_SCRAPER_CREDENTIAL are required")
        return CONFIG_FAILURE
    api = IngestionService.from_config(
        api_client_config(settings, scraper_name=SOURCE_NAME, scraper_credential=credential)
    )
    details = Path(config.output_dir) / "details.json"
    details.parent.mkdir(parents=True, exist_ok=True)
    runs = RunStore(Path(config.output_dir) / "listener")
    logger.info("Listener started (queue=%s)", config.sqs_queue_name)
    run_consumer(
        queue,
        DetailHandler(
            BankAuctionsScraper(settings),
            api,
            details,
            runs,
            settings.ingestion_run_mode,
            settings.http_timeout,
            logger,
        ),
        settings=ConsumerSettings(
            max_messages=1,
            wait_time_seconds=settings.sqs_wait_time_seconds,
            visibility_timeout_seconds=settings.sqs_visibility_timeout_seconds,
            heartbeat_interval_seconds=float(settings.sqs_heartbeat_interval_seconds),
            max_receive_count=5,
        ),
        shutdown=shutdown,
        logger=logger,
    )
    return SUCCESS
