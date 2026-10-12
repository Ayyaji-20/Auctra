from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchMeta, BatchRunSummary
from ingestion.v1.serializer import serialize_record
from scrapers.sinks.local_json import LocalJsonBatchSink
from scrapers.sources.baank_net import BaankNetScraper
from tests.ingestion.v1.conftest import validate_against_schema

OBSERVED_AT = datetime(2026, 8, 15, 8, 31, 0, tzinfo=timezone.utc)


def _wire_record() -> dict:
    fixtures = Path(__file__).resolve().parents[2] / "fixtures" / "baanknet"
    body = json.loads((fixtures / "listing_normal.json").read_text(encoding="utf-8"))
    scraper = BaankNetScraper(Settings(scraper_request_delay_seconds=0.01, _env_file=None))
    hits = scraper._extract_properties(body)
    auction = scraper._try_map_item(hits[0])
    assert auction is not None
    return serialize_record(auction, observed_at=OBSERVED_AT)


def _meta(sequence: int, record_count: int) -> BatchMeta:
    batch_id = f"run-abc:{sequence:04d}"
    return BatchMeta(
        client_run_id="run-abc",
        source_name="BAANKNET",
        scope={"cityId": 3974, "bankId": 11},
        sequence=sequence,
        record_count=record_count,
        idempotency_key=batch_id,
        batch_id=batch_id,
    )


def test_local_json_sink_writes_wrapper_and_validates_wire(tmp_path, batch_request_schema):
    sink = LocalJsonBatchSink(tmp_path, client_run_id="run-abc")
    wire = _wire_record()
    batch = {
        "contractVersion": "1.0",
        "batchId": "run-abc:0001",
        "sequence": 1,
        "records": [wire],
    }
    result = sink.accept_batch(batch, meta=_meta(1, 1))

    assert result.sequence == 1
    assert result.created is True
    assert result.is_replay is False
    assert result.record_count == 1
    assert result.valid_count == 1
    assert result.invalid_count == 0
    assert len(result.results) == 1
    assert result.results[0].record_key == wire["recordKey"]
    assert result.results[0].status == "VALID"

    batch_path = sink.run_dir / "batch-0001.json"
    assert batch_path.is_file()
    envelope = json.loads(batch_path.read_text(encoding="utf-8"))
    assert envelope["sourceName"] == "BAANKNET"
    assert envelope["clientRunId"] == "run-abc"
    assert envelope["recordCount"] == 1
    assert envelope["idempotencyKey"] == "run-abc:0001"
    validate_against_schema(envelope["request"], batch_request_schema)

    # Replay
    replay_result = sink.accept_batch(batch, meta=_meta(1, 1))
    assert replay_result.sequence == 1
    assert replay_result.created is False
    assert replay_result.is_replay is True


def test_local_json_sink_writes_run_summary(tmp_path):
    sink = LocalJsonBatchSink(tmp_path, client_run_id="run-abc")
    wire = _wire_record()
    batch = {
        "contractVersion": "1.0",
        "batchId": "run-abc:0001",
        "sequence": 1,
        "records": [wire],
    }
    sink.accept_batch(batch, meta=_meta(1, 1))

    summary = BatchRunSummary(
        client_run_id="run-abc",
        source_name="BAANKNET",
        scope={"cityId": 3974},
        batch_count=1,
        submitted_record_count=1,
        last_sequence=1,
        locally_rejected_count=0,
        batch_sequences=[1],
    )
    sink.write_run_summary(summary)

    summary_path = sink.run_dir / "run-summary.json"
    payload = json.loads(summary_path.read_text(encoding="utf-8"))
    assert payload["batchCount"] == 1
    assert payload["submittedRecordCount"] == 1
    assert payload["batchPaths"] == ["batch-0001.json"]
    assert payload["runState"] == "complete"
    assert payload["error"] is None
