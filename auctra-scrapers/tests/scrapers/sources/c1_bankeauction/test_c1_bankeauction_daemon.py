from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from scrapers.sources.c1_bankeauction.checkpoint import (
    CLOSED,
    FAILED,
    HANDED_OFF,
    CheckpointStore,
)
from scrapers.sources.c1_bankeauction.daemon import C1Daemon
from scrapers.sources.c1_bankeauction.listing import ListingRow
from scrapers.sources.c1_bankeauction.messages import (
    DiscoveryFinished,
    ListingMessage,
    MessageError,
    decode,
    encode,
)
from scrapers.workqueue.queue import TransientQueueError
from tests.scrapers.sources.c1_bankeauction.fakes import FakeApi
from tests.scrapers.sources.c1_bankeauction.helpers import FAST, FakeSite, fake_scraper, make_row
from tests.support.fake_message_queue import FakeMessageQueue

NOW = datetime(2026, 11, 8, 6, 0, tzinfo=timezone.utc)
RUNTIME = object()


class Clock:
    def __init__(self) -> None:
        self.now = NOW

    def __call__(self) -> datetime:
        return self.now


def _daemon(settings, site, tmp_path, *, api=None, queue=None, should_stop=lambda: False, clock=None):
    api = api or FakeApi()
    queue = queue or FakeMessageQueue()
    store = CheckpointStore(tmp_path / "checkpoints")
    daemon = C1Daemon(
        settings,
        FAST,
        site=fake_scraper(settings, site),
        api=api,
        queue=queue,
        store=store,
        should_stop=should_stop,
        now_fn=clock or Clock(),
    )
    return daemon, api, queue, store


def _decoded(queue):
    return [decode(body) for body in queue.sent]


def test_messages_round_trip():
    row = ListingRow(event_id="7", product_id="100007", city="Pune", state="Maharashtra")
    assert decode(encode(ListingMessage("c", "r", row))) == ListingMessage("c", "r", row)
    finished = DiscoveryFinished("c", "r", "INVENTORY", 3, True, 3, 3, 3, [])
    assert decode(encode(finished)) == finished


@pytest.mark.parametrize(
    "body",
    [
        "not json",
        json.dumps({"schemaVersion": 1, "source": "baank_net", "clientRunId": "c", "crawlRunId": "r"}),
        json.dumps({"schemaVersion": 2, "source": "c1_bankeauction", "clientRunId": "c", "crawlRunId": "r"}),
        json.dumps({"schemaVersion": 1, "source": "c1_bankeauction", "clientRunId": "c", "crawlRunId": "r", "kind": "x"}),
    ],
)
def test_foreign_or_unknown_messages_are_rejected(body):
    with pytest.raises(MessageError):
        decode(body)


def test_a_due_run_is_started_crawled_and_handed_to_the_listener(settings, tmp_path):
    site = FakeSite([make_row(i, 100_000 + i) for i in range(1, 16)])
    daemon, api, queue, store = _daemon(settings, site, tmp_path)

    assert daemon.on_due(RUNTIME) is True

    messages = _decoded(queue)
    listings = [m for m in messages if isinstance(m, ListingMessage)]
    assert sorted(m.row.event_id for m in listings) == sorted(str(i) for i in range(1, 16))
    assert all(m.row.state == "Maharashtra" for m in listings)
    assert isinstance(messages[-1], DiscoveryFinished)
    assert messages[-1].discovered_count == 15
    assert messages[-1].discovery_complete is True
    [checkpoint] = store.open_runs()
    assert checkpoint.status == HANDED_OFF
    assert len(api.starts) == 1


def test_no_second_run_while_the_listener_still_has_one(settings, tmp_path):
    site = FakeSite([make_row(1, 100_001)])
    daemon, api, queue, _ = _daemon(settings, site, tmp_path)
    daemon.on_due(RUNTIME)
    sent = len(queue.sent)

    daemon.on_due(RUNTIME)
    assert len(api.starts) == 1
    assert len(queue.sent) == sent


def test_a_new_run_starts_once_the_previous_one_closed(settings, tmp_path):
    site = FakeSite([make_row(1, 100_001)])
    daemon, api, _, store = _daemon(settings, site, tmp_path)
    daemon.on_due(RUNTIME)
    [first] = store.open_runs()
    api.runs[first.client_run_id].status = "COMPLETED"

    daemon.on_due(RUNTIME)
    assert len(set(api.starts)) == 2
    assert store.load(first.client_run_id).status == CLOSED


def test_an_interrupted_crawl_resumes_without_queueing_twice(settings, tmp_path):
    site = FakeSite([make_row(i, 100_000 + i) for i in range(1, 36)])
    stop = {"after": 3, "calls": 0}

    def should_stop():
        stop["calls"] += 1
        return stop["after"] is not None and stop["calls"] > stop["after"]

    daemon, api, queue, store = _daemon(settings, site, tmp_path, should_stop=should_stop)
    daemon.on_due(RUNTIME)
    [paused] = store.open_runs()
    assert paused.status != HANDED_OFF

    stop["after"] = None
    daemon.on_due(RUNTIME)
    listings = [m for m in _decoded(queue) if isinstance(m, ListingMessage)]
    assert sorted(m.row.event_id for m in listings) == sorted(str(i) for i in range(1, 36))
    assert set(api.starts) == {paused.client_run_id}


def test_rows_recorded_but_not_sent_are_sent_on_resume(settings, tmp_path):
    site = FakeSite([make_row(i, 100_000 + i) for i in range(1, 6)])
    queue = FakeMessageQueue()
    original = queue.send_many
    failures = {"left": 1}

    def flaky(bodies):
        if failures["left"]:
            failures["left"] -= 1
            raise TransientQueueError("SQS down")
        original(bodies)

    queue.send_many = flaky
    daemon, _, _, store = _daemon(settings, site, tmp_path, queue=queue)
    daemon.on_due(RUNTIME)
    [checkpoint] = store.open_runs()
    assert checkpoint.unsent()

    daemon.on_due(RUNTIME)
    listings = [m for m in _decoded(queue) if isinstance(m, ListingMessage)]
    assert sorted(m.row.event_id for m in listings) == ["1", "2", "3", "4", "5"]


def test_a_run_already_closed_on_the_api_is_not_crawled_again(settings, tmp_path):
    site = FakeSite([make_row(1, 100_001)])
    daemon, api, queue, store = _daemon(settings, site, tmp_path)
    checkpoint = daemon._new_run()
    api.start_run({"clientRunId": checkpoint.client_run_id}, idempotency_key="x")
    api.runs[checkpoint.client_run_id].status = "FAILED"

    daemon.on_due(RUNTIME)
    assert store.load(checkpoint.client_run_id).status == CLOSED
    assert queue.sent == []


def test_a_run_open_longer_than_36_hours_is_failed(settings, tmp_path):
    site = FakeSite([make_row(1, 100_001)])
    clock = Clock()
    daemon, api, _, store = _daemon(settings, site, tmp_path, clock=clock)
    daemon.on_due(RUNTIME)
    [checkpoint] = store.open_runs()

    clock.now = NOW + timedelta(hours=37)
    daemon.on_tick()
    assert store.load(checkpoint.client_run_id).status == FAILED
    assert api.fails[0]["error"]["code"] == "MAX_RUN_AGE_EXCEEDED"


def test_listing_format_changes_fail_the_run_after_three_attempts(settings, tmp_path):
    site = FakeSite([make_row(1, 100_001)])
    daemon, api, _, store = _daemon(settings, site, tmp_path)
    original = site.post

    def broken(path, **kwargs):
        response = original(path, **kwargs)
        return type(response)(status_code=200, text="<html>maintenance</html>")

    site.post = broken
    for _ in range(3):
        daemon.on_due(RUNTIME)
    assert store.open_runs() == []
    assert api.fails and api.fails[0]["error"]["code"] == "LISTING_FORMAT_CHANGED"
