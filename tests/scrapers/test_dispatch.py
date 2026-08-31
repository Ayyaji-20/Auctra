import pytest

from scrapers.dispatch import available_sources, dispatch


def test_available_sources_lists_baanknet():
    assert "baanknet" in available_sources()


def test_dispatch_unknown_source_exits():
    with pytest.raises(SystemExit, match="Unknown source"):
        dispatch("not-a-source")
