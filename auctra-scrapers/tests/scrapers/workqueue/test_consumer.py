import json
import threading
import time

import pytest

from scrapers.workqueue.consumer import ConsumerSettings, StopReason, run_consumer
from scrapers.workqueue.message import DeadLetter, Done, Hold, Message, Retry
from scrapers.workqueue.queue import PersistentQueueError, TransientQueueError
from tests.support.fake_message_queue import FakeMessageQueue, FakeShutdown
from utils.logger import get_logger

LOGGER = get_logger("test.consumer")


def _settings(**overrides) -> ConsumerSettings:
    values = dict(
        max_messages=10,
        wait_time_seconds=0,
        visibility_timeout_seconds=2,
        heartbeat_interval_seconds=0.02,
        heartbeat_max_failures=3,
        error_release_delay_seconds=7,
        stop_timeout_seconds=1,
        stop_when_idle_after=3,
    )
    values.update(overrides)
    return ConsumerSettings(**values)


class Recorder:
    def __init__(self, outcome=None):
        self.outcome = outcome or (lambda message: Done())
        self.handled: list[Message] = []
        self.idle = 0
        self.stops: list[StopReason] = []
        self.lost: list[list[str]] = []
        self.events: list[str] = []
        self._lock = threading.Lock()

    def handle(self, message):
        with self._lock:
            self.handled.append(message)
        return self.outcome(message)

    def on_idle(self):
        self.idle += 1

    def on_stop(self, reason):
        self.events.append("on_stop")
        self.stops.append(reason)

    def on_lost(self, messages):
        self.lost.append([m.message_id for m in messages])


def _run(queue, handler, shutdown=None, **settings):
    return run_consumer(
        queue, handler, settings=_settings(**settings), shutdown=shutdown or FakeShutdown(), logger=LOGGER
    )


def test_done_deletes_each_message_and_idle_stops():
    queue = FakeMessageQueue(["a", "b"])
    handler = Recorder()
    assert _run(queue, handler) is StopReason.IDLE
    assert [m.body for m in handler.handled] == ["a", "b"]
    assert len(queue.deleted) == 2
    assert handler.idle == 3
    assert handler.stops == [StopReason.IDLE]


def test_retry_releases_with_delay_and_pauses_receiving():
    queue = FakeMessageQueue(["a"])
    shutdown = FakeShutdown()
    handler = Recorder(lambda m: Retry(delay_seconds=60, pause_seconds=1))
    _run(queue, handler, shutdown)
    assert queue.visibility_changes[0][1] == 60
    assert queue.deleted == []
    assert any(0.5 < s <= 1 for s in shutdown.sleeps)


def test_dead_letter_sends_envelope_then_deletes():
    queue = FakeMessageQueue(['{"clientRunId": "r1"}'])
    handler = Recorder(lambda m: DeadLetter(reason="UNMAPPABLE", error_code="E1", detail="bad"))
    _run(queue, handler)
    envelope = json.loads(queue.dead_letters[0])
    assert envelope["reason"] == "UNMAPPABLE"
    assert envelope["errorCode"] == "E1"
    assert envelope["errorMessage"] == "bad"
    assert envelope["receiveCount"] == 1
    assert envelope["originalMessage"] == {"clientRunId": "r1"}
    assert len(queue.deleted) == 1


def test_dead_letter_failure_does_not_delete():
    queue = FakeMessageQueue(["a"])
    queue.dead_letter_error = TransientQueueError("dlq down")
    _run(queue, Recorder(lambda m: DeadLetter(reason="X", error_code="E")))
    assert queue.deleted == []
    assert queue.visibility_changes[0][1] == 7


def test_handler_exception_releases_with_error_delay():
    def boom(_message):
        raise RuntimeError("boom")

    queue = FakeMessageQueue(["a"])
    _run(queue, Recorder(boom))
    assert queue.deleted == []
    assert queue.visibility_changes[0][1] == 7


def test_hold_is_heartbeated_until_settled_and_double_settle_is_ignored():
    queue = FakeMessageQueue(["a"])
    held: list[Message] = []
    shutdown = FakeShutdown()

    def hold(message):
        held.append(message)
        return Hold()

    def settle_later():
        time.sleep(0.15)
        held[0].settle(Done())
        held[0].settle(Retry(delay_seconds=5))
        time.sleep(0.1)
        shutdown.request()

    threading.Thread(target=settle_later).start()
    reason = _run(queue, Recorder(hold), shutdown, stop_when_idle_after=None)
    assert reason is StopReason.SHUTDOWN
    handle = next(iter(queue.handle_to_id))
    assert any(handle in batch for batch in queue.extended)
    assert queue.deleted == [handle]
    assert queue.visibility_changes == []


def test_stale_receipt_reports_only_that_message_lost():
    queue = FakeMessageQueue(["a", "b"])
    shutdown = FakeShutdown()
    stale_id = "m1"
    queue.extend_fail_handles = {stale_id}
    handler = Recorder(lambda m: Hold())
    threading.Timer(0.2, shutdown.request).start()
    _run(queue, handler, shutdown, stop_when_idle_after=None)
    assert handler.lost == [[stale_id]]
    released = [h for h, seconds in queue.visibility_changes if seconds == 0]
    assert [queue.handle_to_id[h] for h in released] == ["m2"]


def test_repeated_heartbeat_failure_stops_with_ownership_lost():
    queue = FakeMessageQueue(["a"])
    queue.extend_error = TransientQueueError("sqs down")
    handler = Recorder(lambda m: Hold())
    reason = _run(queue, handler, stop_when_idle_after=None)
    assert reason is StopReason.OWNERSHIP_LOST
    assert handler.lost == [["m1"]]
    assert handler.stops == [StopReason.OWNERSHIP_LOST]


def test_shutdown_calls_on_stop_then_releases_unsettled_messages():
    queue = FakeMessageQueue(["a"])
    shutdown = FakeShutdown()
    handler = Recorder(lambda m: Hold())
    threading.Timer(0.1, shutdown.request).start()
    assert _run(queue, handler, shutdown, stop_when_idle_after=None) is StopReason.SHUTDOWN
    assert handler.events == ["on_stop"]
    assert [seconds for _h, seconds in queue.visibility_changes] == [0]


def test_settle_after_stop_is_ignored():
    queue = FakeMessageQueue(["a"])
    held: list[Message] = []

    def hold(message):
        held.append(message)
        return Hold()

    _run(queue, Recorder(hold))
    held[0].settle(Done())
    assert queue.deleted == []


def test_concurrency_handles_every_message():
    queue = FakeMessageQueue([str(i) for i in range(20)])
    handler = Recorder()
    assert _run(queue, handler, concurrency=4) is StopReason.IDLE
    assert sorted(m.body for m in handler.handled) == sorted(str(i) for i in range(20))
    assert len(queue.deleted) == 20


def test_transient_receive_errors_are_retried_and_persistent_stops():
    queue = FakeMessageQueue(["a"])
    queue.receive_errors = [TransientQueueError("blip")]
    handler = Recorder()
    assert _run(queue, handler) is StopReason.IDLE
    assert len(handler.handled) == 1

    failing = FakeMessageQueue(["a"])
    failing.receive_errors = [PersistentQueueError("no queue")]
    handler = Recorder()
    assert _run(failing, handler) is StopReason.QUEUE_FAILED
    assert handler.handled == []
    assert handler.stops == [StopReason.QUEUE_FAILED]


def test_last_attempt_flag_uses_max_receive_count():
    queue = FakeMessageQueue()
    queue.add("late", receive_count=4)
    queue.add("early")
    handler = Recorder()
    _run(queue, handler, max_receive_count=5)
    flags = {m.body: m.is_last_attempt for m in handler.handled}
    assert flags == {"late": True, "early": False}


@pytest.mark.parametrize(
    "overrides",
    [
        dict(max_messages=0),
        dict(max_messages=11),
        dict(wait_time_seconds=21),
        dict(visibility_timeout_seconds=0),
        dict(heartbeat_interval_seconds=1, heartbeat_max_failures=3, visibility_timeout_seconds=3),
        dict(concurrency=0),
        dict(stop_when_idle_after=0),
    ],
)
def test_settings_validation(overrides):
    with pytest.raises(ValueError):
        _settings(**overrides)
