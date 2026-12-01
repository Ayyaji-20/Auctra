from __future__ import annotations

import logging
from datetime import datetime, timezone

import pytest

from scrapers.sources.c1_bankeauction.checkpoint import (
    DISCOVERING,
    C1Checkpoint,
    CheckpointError,
    CheckpointStore,
)
from scrapers.sources.c1_bankeauction.discovery import (
    Discovery,
    discovery_problems,
    is_discovery_complete,
)
from scrapers.sources.c1_bankeauction.listing import ListingPage, ListingRow
from scrapers.sources.c1_bankeauction.paging import LeafProgress, page_leaf
from scrapers.sources.c1_bankeauction.price_split import Leaf
from tests.scrapers.sources.c1_bankeauction.helpers import FakeSite, fake_scraper, make_row

LOG = logging.getLogger("test")


def _checkpoint(mode: str = "INVENTORY") -> C1Checkpoint:
    now = datetime(2026, 11, 8, tzinfo=timezone.utc).isoformat()
    return C1Checkpoint(client_run_id="run-1", mode=mode, status=DISCOVERING, started_at=now, updated_at=now)


class _Interrupt(Exception):
    pass


def _discovery(scraper, checkpoint, *, store=None, stop_after_saves=None, limit=None):
    recorded: list[str] = []
    saves = {"n": 0}

    def record(rows, state_name):
        recorded.extend(row.event_id for row in checkpoint.add_rows(rows, state_name))

    def save():
        saves["n"] += 1
        if store is not None:
            store.save(checkpoint)
        if stop_after_saves is not None and saves["n"] >= stop_after_saves:
            raise _Interrupt

    discovery = Discovery(
        site=scraper,
        checkpoint=checkpoint,
        record=record,
        save=save,
        should_stop=lambda: False,
        logger=LOG,
        limit=limit,
    )
    return discovery, recorded


def test_a_full_walk_queues_every_auction_once_and_is_complete(settings):
    site = FakeSite([make_row(i, 100_000 + i) for i in range(1, 36)])
    checkpoint = _checkpoint()
    discovery, recorded = _discovery(fake_scraper(settings, site), checkpoint)

    assert discovery.run() is True
    assert sorted(recorded, key=int) == [str(i) for i in range(1, 36)]
    assert checkpoint.live_total_at_end == 35
    assert is_discovery_complete(checkpoint), discovery_problems(checkpoint)


def test_a_crash_resumes_from_the_saved_page_without_queueing_twice(settings, tmp_path):
    site = FakeSite([make_row(i, 100_000 + i) for i in range(1, 36)])
    store = CheckpointStore(tmp_path)
    checkpoint = _checkpoint()
    first, recorded_before = _discovery(fake_scraper(settings, site), checkpoint, store=store, stop_after_saves=6)
    with pytest.raises(_Interrupt):
        first.run()

    resumed = store.load("run-1")
    second, recorded_after = _discovery(fake_scraper(settings, site), resumed, store=store)
    assert second.run() is True
    assert sorted(recorded_before + recorded_after, key=int) == [str(i) for i in range(1, 36)]
    assert len(resumed.ledger) == 35


def test_development_cap_is_a_flag_and_never_complete(settings):
    site = FakeSite([make_row(i, 100_000 + i) for i in range(1, 36)])
    checkpoint = _checkpoint()
    discovery, recorded = _discovery(fake_scraper(settings, site), checkpoint, limit=12)

    assert discovery.run() is True
    assert len(recorded) == 12
    assert checkpoint.capped
    assert not is_discovery_complete(checkpoint)


def test_development_mode_is_never_complete(settings):
    site = FakeSite([make_row(1, 100_001)])
    checkpoint = _checkpoint(mode="DEVELOPMENT")
    discovery, _ = _discovery(fake_scraper(settings, site), checkpoint)
    discovery.run()
    assert not is_discovery_complete(checkpoint)


def test_a_large_no_state_gap_makes_discovery_incomplete(settings):
    rows = [make_row(i, 100_000 + i) for i in range(1, 21)]
    site = FakeSite(rows, states={str(i): "99" for i in range(1, 11)})  # 10 auctions under no known state
    checkpoint = _checkpoint()
    discovery, recorded = _discovery(fake_scraper(settings, site), checkpoint)

    discovery.run()
    assert len(recorded) == 10
    assert not is_discovery_complete(checkpoint)
    assert any("gap 10" in p for p in discovery_problems(checkpoint))


def test_checkpoint_round_trips_through_the_store(tmp_path):
    store = CheckpointStore(tmp_path)
    checkpoint = _checkpoint()
    checkpoint.add_rows([ListingRow(event_id="7", product_id="100007", city="Pune")], "Maharashtra")
    store.save(checkpoint)

    loaded = store.load("run-1")
    assert loaded.ledger["7"].row["city"] == "Pune"
    assert [c.client_run_id for c in store.open_runs()] == ["run-1"]


def test_an_unknown_checkpoint_version_is_refused():
    with pytest.raises(CheckpointError):
        C1Checkpoint.from_json({"schemaVersion": 99, "source": "c1_bankeauction"})


def test_malformed_rows_are_a_problem_without_a_second_pass():
    ids = [str(i) for i in range(25)]
    offsets: list[int] = []

    def fetch(lo: int, hi: int, offset: int) -> ListingPage:
        offsets.append(offset)
        rows = [ListingRow(event_id=i, product_id=i) for i in ids[offset : offset + 10]]
        if offset == 10:
            return ListingPage(count=25, rows=rows[:-1], malformed_count=1)
        return ListingPage(count=25, rows=rows)

    leaf = Leaf(0, 100, 25, [ListingRow(event_id=i, product_id=i) for i in ids[:10]])
    result = page_leaf(leaf, fetch)
    assert offsets == [10, 20]
    assert result.problems == ["1 malformed rows"]


def test_page_leaf_resumes_from_saved_progress():
    ids = [str(i) for i in range(30)]
    offsets: list[int] = []

    def fetch(lo: int, hi: int, offset: int) -> ListingPage:
        offsets.append(offset)
        return ListingPage(count=30, rows=[ListingRow(event_id=i, product_id=i) for i in ids[offset : offset + 10]])

    progress = LeafProgress(first_ids=frozenset(ids[:10]), seen_ids=set(ids[:20]), next_offset=20)
    result = page_leaf(Leaf(0, 100, 30), fetch, progress=progress)
    assert offsets == [20]
    assert [row.event_id for row in result.rows] == ids[20:]
    assert result.is_complete
