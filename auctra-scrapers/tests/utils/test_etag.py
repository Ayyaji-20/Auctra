from utils.etag import normalize_etag


def test_normalize_etag_strips_quotes_and_weak_prefix():
    assert normalize_etag('"abc123"') == "abc123"
    assert normalize_etag('W/"abc123"') == "abc123"
    assert normalize_etag("  abc123  ") == "abc123"
    assert normalize_etag(None) is None
    assert normalize_etag('""') is None
