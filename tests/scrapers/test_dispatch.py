import pytest

from scrapers.dispatch import available_sources, dispatch, main


def test_available_sources_lists_baanknet():
    assert "baanknet" in available_sources()


def test_dispatch_unknown_source_exits():
    with pytest.raises(SystemExit, match="Unknown source"):
        dispatch("not-a-source")


def test_dispatch_passes_resume_client_run_id(monkeypatch: pytest.MonkeyPatch):
    captured: dict[str, str | None] = {}

    def fake_main(*, resume_client_run_id: str | None = None) -> None:
        captured["resume_client_run_id"] = resume_client_run_id

    monkeypatch.setattr(
        "scrapers.sources.baank_net.cli.main",
        fake_main,
    )
    run_id = "00000000-0000-4000-8000-000000000001"
    dispatch("baanknet", resume_client_run_id=run_id)
    assert captured["resume_client_run_id"] == run_id


def test_main_parses_optional_client_run_id(monkeypatch: pytest.MonkeyPatch):
    captured: dict[str, str | None] = {}

    def fake_dispatch(
        source_name: str,
        *,
        resume_client_run_id: str | None = None,
    ) -> None:
        captured["source"] = source_name
        captured["resume_client_run_id"] = resume_client_run_id

    monkeypatch.setattr("scrapers.dispatch.dispatch", fake_dispatch)
    run_id = "00000000-0000-4000-8000-000000000002"
    main(["baanknet", run_id])
    assert captured["source"] == "baanknet"
    assert captured["resume_client_run_id"] == run_id
