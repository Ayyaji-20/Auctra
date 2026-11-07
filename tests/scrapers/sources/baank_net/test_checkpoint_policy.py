"""Tests for checkpoint expiry policy."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from scrapers.sources.baank_net.checkpoint import CrawlCheckpoint
from scrapers.sources.baank_net.checkpoint_policy import (
    find_resumable_checkpoint,
    is_checkpoint_expired,
    list_awaiting_worker_checkpoints,
    plan_run_resume,
    resolve_auto_resume,
)
from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX
from ingestion.v1.constants import CONTRACT_VERSION


def _checkpoint(
    *,
    client_run_id: str,
    updated_at: str,
    status: str = "active",
) -> CrawlCheckpoint:
    return CrawlCheckpoint(
        client_run_id=client_run_id,
        source_name=SOURCE_LISTING_PREFIX,
        crawl_scope={"cityId": 3974, "bankId": 11},
        next_page=2,
        last_completed_page=1,
        last_accepted_batch_sequence=1,
        contract_version=CONTRACT_VERSION,
        status=status,  # type: ignore[arg-type]
        updated_at=updated_at,
    )


def test_is_checkpoint_expired_after_24h():
    old = (datetime.now(timezone.utc) - timedelta(hours=25)).replace(microsecond=0)
    checkpoint = _checkpoint(client_run_id="abc", updated_at=old.isoformat())
    assert is_checkpoint_expired(checkpoint, max_age_hours=24) is True


def test_find_resumable_checkpoint_skips_expired(tmp_path):
    fresh = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    stale = (datetime.now(timezone.utc) - timedelta(hours=30)).replace(microsecond=0).isoformat()
    scope = {"cityId": 3974, "bankId": 11}

    for run_id, updated_at in (("fresh", fresh), ("stale", stale)):
        path = tmp_path / f"{run_id}.json"
        import json

        path.write_text(
            json.dumps(
                _checkpoint(client_run_id=run_id, updated_at=updated_at).to_wire()
            ),
            encoding="utf-8",
        )

    found = find_resumable_checkpoint(
        tmp_path,
        crawl_scope=scope,
        max_age_hours=24,
    )
    assert found is not None
    assert found.client_run_id == "fresh"


def _write_checkpoint(tmp_path, run_id: str, updated_at: str) -> None:
    import json

    path = tmp_path / f"{run_id}.json"
    path.write_text(
        json.dumps(
            _checkpoint(client_run_id=run_id, updated_at=updated_at).to_wire()
        ),
        encoding="utf-8",
    )


def test_resolve_auto_resume_counts_expired_discarded(tmp_path):
    fresh = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    stale = (datetime.now(timezone.utc) - timedelta(hours=30)).replace(microsecond=0).isoformat()
    scope = {"cityId": 3974, "bankId": 11}

    _write_checkpoint(tmp_path, "fresh", fresh)
    _write_checkpoint(tmp_path, "stale", stale)

    decision = resolve_auto_resume(tmp_path, crawl_scope=scope, max_age_hours=24)
    assert decision.checkpoint is not None
    assert decision.checkpoint.client_run_id == "fresh"
    assert decision.expired_discarded == 1


def test_plan_run_resume_starts_new_when_only_expired(tmp_path):
    stale = (datetime.now(timezone.utc) - timedelta(hours=30)).replace(microsecond=0).isoformat()
    scope = {"cityId": 3974, "bankId": 11}
    _write_checkpoint(tmp_path, "stale", stale)

    plan = plan_run_resume(tmp_path, crawl_scope=scope, max_age_hours=24)
    assert plan.client_run_id is None
    assert plan.starts_new_run is True
    assert plan.expired_discarded == 1


def test_plan_run_resume_waits_when_enumeration_is_finished(tmp_path):
    fresh = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    scope = {"cityId": 3974, "bankId": 11}
    checkpoint = _checkpoint(client_run_id="fresh", updated_at=fresh)
    finished = checkpoint.mark_enumeration_complete()
    path = tmp_path / "fresh.json"
    import json

    path.write_text(json.dumps(finished.to_wire()), encoding="utf-8")

    plan = plan_run_resume(tmp_path, crawl_scope=scope, max_age_hours=24)
    assert plan.awaits_worker is True
    assert plan.client_run_id == "fresh"
    assert plan.starts_new_run is False


def test_plan_run_resume_prefers_explicit_id(tmp_path):
    plan = plan_run_resume(
        tmp_path,
        crawl_scope={"cityId": 3974, "bankId": 11},
        max_age_hours=24,
        explicit_resume_id="explicit-run",
    )
    assert plan.client_run_id == "explicit-run"
    assert plan.explicit_resume is True
    assert plan.auto_resumed is False


def test_list_awaiting_worker_checkpoints_only_enumerated_active(tmp_path):
    import json

    fresh = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    scope = {"cityId": 3974, "bankId": 11}
    enumerated = _checkpoint(
        client_run_id="enumerated",
        updated_at=fresh,
    ).mark_enumeration_complete(discovered_count=4, is_complete=True)
    incomplete = _checkpoint(client_run_id="incomplete", updated_at=fresh)
    completed = _checkpoint(
        client_run_id="done",
        updated_at=fresh,
        status="completed",
    )

    for checkpoint in (enumerated, incomplete, completed):
        path = tmp_path / f"{checkpoint.client_run_id}.json"
        path.write_text(json.dumps(checkpoint.to_wire()), encoding="utf-8")

    awaiting = list_awaiting_worker_checkpoints(
        tmp_path,
        crawl_scope=scope,
        max_age_hours=24,
    )
    assert [item.client_run_id for item in awaiting] == ["enumerated"]
