import pytest


@pytest.fixture(autouse=True)
def _do_not_install_real_signal_handlers(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "utils.shutdown.install_interrupt_handlers",
        lambda _handler: None,
    )
