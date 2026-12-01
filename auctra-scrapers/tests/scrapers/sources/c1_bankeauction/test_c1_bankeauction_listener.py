from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

from scrapers.sources.c1_bankeauction.listener import (
    FAILED,
    SKIPPED,
    SUBMITTED,
    C1Handler,
    OutcomeStore,
)
from scrapers.sources.c1_bankeauction.listing import ListingRow
from scrapers.sources.c1_bankeauction.messages import DiscoveryFinished, ListingMessage, encode
from scrapers.workqueue.message import DeadLetter, Done, Message, Retry
from services.auctra_api import ApiEnvelopeError
from tests.scrapers.sources.c1_bankeauction.fakes import FakeApi, transient_api_error
from tests.scrapers.sources.c1_bankeauction.helpers import FakeSite, fake_scraper
from utils.http_client import HttpError, HttpResponse

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "c1_bankeauction"
CLIENT = "run-1"
CRAWL = "crawl-1"
NOW = datetime(2026, 11, 8, 6, 0, tzinfo=timezone.utc)


class Clock:
    def __init__(self) -> None:
        self.now = NOW

    def __call__(self) -> datetime:
        return self.now


def _row(event_id: int) -> ListingRow:
    return ListingRow(
        event_id=str(event_id),
        product_id=str(event_id + 100000),
        bank_name="Test Bank",
        description="Plot No. 1, Test Nagar",
        city="Pune",
        reserve_price="500000.00",
        category="Immovable",
        sub_category="Land",
        state="Maharashtra",
    )


def _message(body: str, receive_count: int = 1) -> Message:
    return Message(
        message_id="m",
        body=body,
        receive_count=receive_count,
        sent_at=None,
        is_last_attempt=False,
        receipt_handle="h",
        _settle=lambda message, outcome: None,
    )


def _listing(event_id: int, receive_count: int = 1) -> Message:
    return _message(encode(ListingMessage(CLIENT, CRAWL, _row(event_id))), receive_count)


def _finished(count: int, *, complete: bool = True, mode: str = "INVENTORY") -> Message:
    return _message(encode(DiscoveryFinished(CLIENT, CRAWL, mode, count, complete)))


def _handler(settings, tmp_path, *, site=None, api=None, clock=None, **kwargs):
    site = site or FakeSite([])
    api = api or FakeApi()
    store = OutcomeStore(tmp_path / "listener")
    handler = C1Handler(
        scraper=fake_scraper(settings, site),
        api=api,
        outcomes=store,
        validator=settings.contract_validator(),
        uploader_factory=lambda crawl_run_id: None,
        now_fn=clock or Clock(),
        **kwargs,
    )
    return handler, api, store, site


def _outcomes(store) -> dict:
    return store.load(CLIENT, CRAWL)["outcomes"]


def test_an_auction_is_submitted_in_its_own_batch(settings, tmp_path):
    handler, api, store, _ = _handler(settings, tmp_path)

    assert handler.handle(_listing(1)) == Done()

    [(crawl_run_id, batch, key)] = api.batches
    assert crawl_run_id == CRAWL
    assert batch["sequence"] == 1
    assert [r["recordKey"] for r in batch["records"]] == ["C1BANKEAUCTION:1"]
    assert key == f"{CLIENT}:0001"
    assert _outcomes(store) == {"1": {"status": SUBMITTED, "reason": None}}


def test_a_redelivered_message_is_not_submitted_twice(settings, tmp_path):
    handler, api, _, _ = _handler(settings, tmp_path)
    handler.handle(_listing(1))
    assert handler.handle(_listing(1, receive_count=2)) == Done()
    assert len(api.batches) == 1


def test_the_run_completes_when_every_auction_has_an_outcome(settings, tmp_path):
    handler, api, _, _ = _handler(settings, tmp_path)
    handler.handle(_finished(2))
    assert api.completes == []  # discovery_finished can arrive before the last auction

    handler.handle(_listing(1))
    handler.handle(_listing(2))
    [complete] = api.completes
    assert complete["discoveredCount"] == 2
    assert complete["submittedRecordCount"] == 2
    assert complete["locallyRejectedCount"] == 0
    assert complete["lastSequence"] == 2
    assert complete["isComplete"] is True


def test_a_gone_auction_is_skipped_and_counted(settings, tmp_path):
    site = FakeSite([])

    def gone(path, *, headers=None):
        raise HttpError("not found", status_code=404)

    site.get = gone
    handler, api, store, _ = _handler(settings, tmp_path, site=site)
    handler.handle(_finished(1))

    assert handler.handle(_listing(1)) == Done()
    assert _outcomes(store)["1"]["status"] == SKIPPED
    assert "auction gone" in _outcomes(store)["1"]["reason"]
    assert api.completes[0]["locallyRejectedCount"] == 1
    assert api.completes[0]["isComplete"] is True


def test_a_blank_detail_page_is_skipped(settings, tmp_path):
    site = FakeSite([])
    blank = (FIXTURES / "detail_property_not_found.html").read_text(encoding="utf-8")
    site.get = lambda path, *, headers=None: HttpResponse(200, blank)
    handler, _, store, _ = _handler(settings, tmp_path, site=site)

    assert handler.handle(_listing(1)) == Done()
    assert _outcomes(store)["1"] == {"status": SKIPPED, "reason": "auction gone: blank detail page"}


def test_a_changed_page_format_is_retried_never_skipped_and_pauses_the_listener(settings, tmp_path):
    site = FakeSite([])
    site.get = lambda path, *, headers=None: HttpResponse(200, "<html>new design</html>")
    handler, _, store, _ = _handler(settings, tmp_path, site=site, breaker_threshold=2, breaker_pause_seconds=1800)

    assert handler.handle(_listing(1)) == Retry(delay_seconds=600)
    assert handler.handle(_listing(2)) == Retry(delay_seconds=600, pause_seconds=1800)
    assert _outcomes(store) == {}


def test_a_temporary_site_error_is_retried(settings, tmp_path):
    site = FakeSite([])

    def busy(path, *, headers=None):
        raise HttpError("busy", status_code=503)

    site.get = busy
    handler, _, _, _ = _handler(settings, tmp_path, site=site)
    assert handler.handle(_listing(1)) == Retry(delay_seconds=60)


def test_a_poison_message_is_dead_lettered(settings, tmp_path):
    handler, _, _, _ = _handler(settings, tmp_path)
    outcome = handler.handle(_message('{"source": "baank_net"}'))
    assert isinstance(outcome, DeadLetter)
    assert outcome.reason == "POISON"


def test_messages_for_a_closed_run_are_dropped(settings, tmp_path):
    handler, api, _, site = _handler(settings, tmp_path)
    api.get_run(CRAWL).status = "FAILED"

    assert handler.handle(_listing(1)) == Done()
    assert not [r for r in site.requests if r[0] == "GET"]
    assert api.batches == []


def test_a_batch_interrupted_by_an_api_outage_is_replayed_with_the_same_id(settings, tmp_path):
    handler, api, store, _ = _handler(settings, tmp_path)
    api.batch_errors.append(transient_api_error())

    assert handler.handle(_listing(1)) == Retry(delay_seconds=60)
    assert store.load(CLIENT, CRAWL)["journal"]["batchId"] == f"{CLIENT}:0001"

    assert handler.handle(_listing(1, receive_count=2)) == Done()
    assert [key for _, _, key in api.batches] == [f"{CLIENT}:0001"]
    assert _outcomes(store)["1"]["status"] == SUBMITTED


def test_a_record_the_api_rejects_is_failed_and_the_run_is_not_complete(settings, tmp_path):
    handler, api, store, _ = _handler(settings, tmp_path)
    handler.handle(_finished(1))
    api.batch_errors.append(ApiEnvelopeError("rejected", code="VALIDATION_FAILED", status_code=400, retryable=False))

    outcome = handler.handle(_listing(1))
    assert isinstance(outcome, DeadLetter)
    assert _outcomes(store)["1"]["status"] == FAILED
    assert api.completes[0]["isComplete"] is False


def test_a_stuck_run_is_completed_as_incomplete_after_six_hours(settings, tmp_path):
    clock = Clock()
    handler, api, _, _ = _handler(settings, tmp_path, clock=clock)
    handler.handle(_finished(3))
    handler.handle(_listing(1))
    handler.on_idle()
    assert api.completes == []

    clock.now = NOW + timedelta(hours=7)
    handler.on_idle()
    [complete] = api.completes
    assert complete["isComplete"] is False
    assert complete["discoveredCount"] == 3
    assert complete["submittedRecordCount"] == 1


class _Uploader:
    def upload_record_assets(self, auction, *, record_key):
        return auction

    def store_document_bytes(self, data, **kwargs):
        raise AssertionError("no notice should be stored in this test")


def test_a_temporary_nit_failure_is_retried_then_sent_without_the_notice(settings, tmp_path):
    handler, api, store, _ = _handler(settings, tmp_path)
    handler._uploader_factory = lambda crawl_run_id: _Uploader()

    def busy(url, **kwargs):
        raise HttpError("busy", status_code=503)

    handler._scraper.download = busy
    assert handler.handle(_listing(1)) == Retry(delay_seconds=300)
    assert api.batches == []

    assert handler.handle(_listing(1, receive_count=5)) == Done()
    [(_, batch, _)] = api.batches
    assert all(doc["documentType"] != "NOTICE" for doc in batch["records"][0].get("documents", []))
    assert _outcomes(store)["1"]["status"] == SUBMITTED


def test_a_development_run_is_never_complete(settings, tmp_path):
    handler, api, _, _ = _handler(settings, tmp_path)
    handler.handle(_finished(1, mode="DEVELOPMENT"))
    handler.handle(_listing(1))
    assert api.completes[0]["isComplete"] is False
