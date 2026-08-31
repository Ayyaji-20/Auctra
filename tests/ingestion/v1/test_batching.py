from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, estimate_body_bytes
from ingestion.v1.constants import V1_LIMITS
from ingestion.v1.serializer import serialize_record
from scrapers.sources.baank_net import BaankNetScraper
from tests.ingestion.v1.conftest import validate_against_schema

OBSERVED_AT = datetime(2026, 8, 15, 8, 31, 0, tzinfo=timezone.utc)
SCOPE = {"cityId": 3974, "bankId": 11}
CLIENT_RUN_ID = "test-run-001"


def _wire_record(name: str = "listing_normal.json") -> dict:
    fixtures = Path(__file__).resolve().parents[2] / "fixtures" / "baanknet"
    body = json.loads((fixtures / name).read_text(encoding="utf-8"))
    scraper = BaankNetScraper(Settings(scraper_request_delay_seconds=0.01, _env_file=None))
    hits = scraper._extract_properties(body)
    auction = scraper._try_map_item(hits[0])
    assert auction is not None
    return serialize_record(auction, observed_at=OBSERVED_AT)


def _wire_record_variant(index: int, name: str = "listing_normal.json") -> dict:
    wire = _wire_record(name)
    suffix = str(index)
    wire = dict(wire)
    wire["recordKey"] = f"BAANKNET:variant-{suffix}"
    wire["sourceRecordId"] = f"variant-{suffix}"
    return wire


def _buffer(batch_size: int) -> BatchBuffer:
    return BatchBuffer(
        batch_size,
        client_run_id=CLIENT_RUN_ID,
        source_name="BAANKNET",
        scope=SCOPE,
    )


def _commit(buffer: BatchBuffer, batches: list[tuple[dict, object]]) -> None:
    for _, meta in batches:
        buffer.commit_accepted(meta)


def test_zero_records_emits_no_batches():
    buffer = _buffer(10)
    assert buffer.flush() == []
    summary = buffer.run_summary()
    assert summary.batch_count == 0
    assert summary.submitted_record_count == 0
    assert summary.last_sequence == 0


def test_partial_batch_flushes_remaining_records():
    buffer = _buffer(10)
    wire = _wire_record()
    assert buffer.add(wire) == []
    flushed = buffer.flush()
    assert len(flushed) == 1
    batch, meta = flushed[0]
    assert meta.sequence == 1
    assert meta.record_count == 1
    assert len(batch["records"]) == 1
    assert batch["batchId"] == f"{CLIENT_RUN_ID}:0001"
    _commit(buffer, flushed)
    summary = buffer.run_summary()
    assert summary.batch_count == 1
    assert summary.submitted_record_count == 1
    assert summary.last_sequence == 1


def test_exact_size_batch_flushes_once_on_fill():
    buffer = _buffer(2)
    assert buffer.add(_wire_record_variant(1)) == []
    flushed = buffer.add(_wire_record_variant(2))
    assert len(flushed) == 1
    batch, meta = flushed[0]
    assert meta.record_count == 2
    assert meta.sequence == 1
    _commit(buffer, flushed)
    assert buffer.flush() == []


def test_multi_batch_sequences_are_monotonic():
    buffer = _buffer(2)
    batches: list[tuple[dict, object]] = []
    for index in range(5):
        batches.extend(buffer.add(_wire_record_variant(index)))
    batches.extend(buffer.flush())

    _commit(buffer, batches)
    assert len(batches) == 3
    assert [meta.sequence for _, meta in batches] == [1, 2, 3]
    assert [meta.record_count for _, meta in batches] == [2, 2, 1]
    summary = buffer.run_summary()
    assert summary.batch_count == 3
    assert summary.submitted_record_count == 5
    assert summary.last_sequence == 3


def test_batch_ids_are_deterministic_for_replay():
    buffer = _buffer(1)
    wire = _wire_record()
    batch_a, meta_a = buffer.add(wire)[0]
    buffer_b = _buffer(1)
    batch_b, meta_b = buffer_b.add(wire)[0]
    assert meta_a.batch_id == meta_b.batch_id == f"{CLIENT_RUN_ID}:0001"
    assert batch_a["batchId"] == batch_b["batchId"]


def test_estimate_body_bytes_under_contract_limit():
    buffer = _buffer(V1_LIMITS["maxBatchRecords"])
    for index in range(V1_LIMITS["maxBatchRecords"]):
        flushed = buffer.add(_wire_record_variant(index))
        if flushed:
            batch, _ = flushed[0]
            assert estimate_body_bytes(batch) <= V1_LIMITS["maxBodyBytes"]


def test_flushed_batch_validates_against_schema(batch_request_schema):
    buffer = _buffer(1)
    flushed = buffer.add(_wire_record())
    assert len(flushed) == 1
    batch, _ = flushed[0]
    validate_against_schema(batch, batch_request_schema)


def test_uncommitted_batch_does_not_advance_sequence():
    buffer = _buffer(1)
    flushed = buffer.add(_wire_record())
    assert len(flushed) == 1
    assert buffer.last_sequence == 0
    assert buffer.run_summary().batch_count == 0
    _commit(buffer, flushed)
    assert buffer.last_sequence == 1


def test_duplicate_record_key_in_buffer_raises():
    buffer = _buffer(10)
    wire = _wire_record()
    buffer.add(wire)
    with pytest.raises(ValueError, match="Duplicate recordKey"):
        buffer.add(wire)


def test_missing_record_key_raises():
    buffer = _buffer(10)
    with pytest.raises(ValueError, match="recordKey"):
        buffer.add({"sourceRecordId": "1"})
