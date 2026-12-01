from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from scrapers.base.exceptions import ScrapeError
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.sources.baank_net.run.wiring import bind_server_crawl_run


def _sink(status: str) -> MagicMock:
    sink = MagicMock(spec=HttpBatchSink)
    sink.crawl_run_id = "crawl-1"
    sink.server_run_status = status
    sink.server_last_accepted_sequence = 0
    sink.max_batch_records = 100
    return sink


@pytest.mark.parametrize("status", ["COMPLETED", "FAILED"])
def test_a_finished_server_run_is_not_enumerated_again(status):
    scraper = MagicMock()
    scraper.last_checkpoint.status = "active"
    scraper.last_checkpoint.client_run_id = "run-1"
    store = MagicMock()
    with pytest.raises(ScrapeError, match=f"already {status}"):
        bind_server_crawl_run(scraper, store, _sink(status))
    store.update.assert_called_once()
    assert store.update.call_args.args[0] == "run-1"
    current = MagicMock()
    store.update.call_args.args[1](current)
    current.mark_cancelled.assert_called_once_with(reason="SERVER_RUN_FINISHED", backend_confirmed=True)


@pytest.mark.parametrize("status", ["STARTED", "RECEIVING"])
def test_a_live_server_run_is_bound(status):
    scraper = MagicMock()
    scraper.last_checkpoint = None
    bind_server_crawl_run(scraper, MagicMock(), _sink(status))
    assert scraper.last_crawl_run_id == "crawl-1"
