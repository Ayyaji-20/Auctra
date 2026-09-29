"""Tests for run exit-code resolution."""

from __future__ import annotations

from unittest.mock import MagicMock

from scrapers.sources.baank_net import exit_codes as codes
from scrapers.sources.baank_net.models import DiscoveryRunResult
from scrapers.sources.baank_net.run.outcome import resolve_exit_code


def _scraper(*, discovery=None, batch=None):
    scraper = MagicMock()
    scraper.last_discovery = discovery
    scraper.last_batch_run = batch
    return scraper


def test_resolve_exit_code_success_for_complete_discovery():
    discovery = DiscoveryRunResult(
        filters={},
        page_size=25,
        max_pages=None,
        end_page=None,
        start_page=1,
        pages_visited=2,
        listing_refs=[],
        run_state="complete",
        is_complete=True,
        stop_reason="source_termination",
    )
    assert resolve_exit_code(_scraper(discovery=discovery)) == codes.SUCCESS


def test_resolve_exit_code_partial_for_policy_pause():
    discovery = DiscoveryRunResult(
        filters={},
        page_size=25,
        max_pages=None,
        end_page=None,
        start_page=1,
        pages_visited=1,
        listing_refs=[],
        run_state="limited",
        is_complete=False,
        stop_reason="paused_by_policy",
    )
    assert resolve_exit_code(_scraper(discovery=discovery)) == codes.PARTIAL


def test_resolve_exit_code_runtime_failure_from_batch_summary():
    batch = MagicMock(run_state="failed")
    assert resolve_exit_code(_scraper(batch=batch)) == codes.RUNTIME_FAILURE


def test_resolve_exit_code_interrupted():
    assert resolve_exit_code(_scraper(), interrupted=True) == codes.INTERRUPTED
