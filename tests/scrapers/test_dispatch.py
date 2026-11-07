import pytest

from scrapers.dispatch import available_sources, dispatch, main


def test_available_sources_lists_baanknet():
    assert "baanknet" in available_sources()


def test_dispatch_unknown_source_exits():
    with pytest.raises(SystemExit, match="Unknown source"):
        dispatch("not-a-source")


def test_dispatch_forwards_argv(monkeypatch: pytest.MonkeyPatch):
    captured: dict[str, list[str] | None] = {"argv": None}

    def fake_main(argv: list[str] | None = None) -> None:
        captured["argv"] = argv

    monkeypatch.setattr(
        "scrapers.sources.baank_net.cli.main",
        fake_main,
    )
    run_id = "00000000-0000-4000-8000-000000000001"
    dispatch("baanknet", argv=["--resume", run_id])
    assert captured["argv"] == ["--resume", run_id]


def test_main_parses_source_argv(monkeypatch: pytest.MonkeyPatch):
    captured: dict[str, object] = {}

    def fake_dispatch(source_name: str, *, argv: list[str] | None = None) -> None:
        captured["source"] = source_name
        captured["argv"] = argv

    monkeypatch.setattr("scrapers.dispatch.dispatch", fake_dispatch)
    run_id = "00000000-0000-4000-8000-000000000002"
    main(["baanknet", "--resume", run_id])
    assert captured["source"] == "baanknet"
    assert captured["argv"] == ["--resume", run_id]


def test_main_help_lists_supervisor(capsys: pytest.CaptureFixture[str]):
    with pytest.raises(SystemExit) as exited:
        main(["--help"])
    assert exited.value.code == 0
    out = capsys.readouterr().out
    assert "python run.py scrapers" in out
    assert "<source> daemon" in out
    assert "<source> listener" in out
    assert "combined" not in out.lower()
