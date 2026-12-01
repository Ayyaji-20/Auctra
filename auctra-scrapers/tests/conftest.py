import os

import pytest

from config.settings import Settings

pytest_plugins = ["tests.ingestion.v1.conftest"]


@pytest.fixture(autouse=True)
def _isolate_cwd(tmp_path, monkeypatch: pytest.MonkeyPatch):
    """Keep relative output/ writes inside pytest's temp dir, never the repo."""
    monkeypatch.chdir(tmp_path)


@pytest.fixture(autouse=True)
def _in_memory_sqs_by_default(monkeypatch: pytest.MonkeyPatch, request):
    """Keep BaankNet tests offline unless a case opts into real SQS."""
    if request.node.get_closest_marker("integration") is not None:
        return
    from tests.support.in_memory_queue import InMemoryPropertyWorkQueue

    def _default_queue():
        return InMemoryPropertyWorkQueue()

    monkeypatch.setattr(
        "scrapers.sources.baank_net.work_queue.factory.create_property_work_queue",
        lambda settings, **kwargs: _default_queue(),
    )
    # Wiring binds the factory at import time; patch the use-site too.
    monkeypatch.setattr(
        "scrapers.sources.baank_net.run.wiring.create_property_work_queue",
        lambda settings, **kwargs: _default_queue(),
    )


@pytest.fixture(autouse=True)
def _clear_scraper_env(monkeypatch: pytest.MonkeyPatch, request):
    """Prevent local shell env vars from affecting tests."""
    if request.node.get_closest_marker("integration") is not None:
        return
    for key in list(os.environ):
        upper = key.upper()
        if upper.endswith("_API_KEY") or upper.endswith("_REQUEST_DELAY_SECONDS"):
            if upper != "SCRAPER_REQUEST_DELAY_SECONDS":
                monkeypatch.delenv(key, raising=False)
        if upper.startswith("BAANK_NET_"):
            monkeypatch.delenv(key, raising=False)
        if upper.startswith("AWS_") or upper.startswith("SQS_"):
            monkeypatch.delenv(key, raising=False)
        if upper.startswith("INGESTION_"):
            monkeypatch.delenv(key, raising=False)
        # Ingestion API config only; AUCTRA_API_CONTRACTS must survive for CI.
        if upper in {"AUCTRA_API_BASE_URL", "SCRAPER_VERSION"} or upper.endswith(
            "_SCRAPER_CREDENTIAL"
        ):
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("AWS_REGION", "ap-south-1")
    monkeypatch.setenv("SQS_FINAL_DRAIN_TIMEOUT_SECONDS", "1")
    monkeypatch.setenv("SQS_WAIT_TIME_SECONDS", "1")
    monkeypatch.setenv("SQS_EMPTY_RECEIVE_STREAK", "1")
    monkeypatch.setenv("SQS_HEARTBEAT_INTERVAL_SECONDS", "1")


@pytest.fixture
def settings() -> Settings:
    return Settings(
        scraper_request_delay_seconds=0.01,
        bank_a_api_key="test-bank-a-key",
    )

