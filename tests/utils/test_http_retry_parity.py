from io import BytesIO
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError

import pytest

from utils.binary_http import download_bytes
from utils.http_client import DEFAULT_RETRYABLE_STATUS_CODES, HttpClient, HttpError, send_with_retries
from utils.http_headers import header_value


def _http_error(code: int, headers: dict[str, str] | None = None) -> HTTPError:
    return HTTPError("https://x.test", code, "", headers or {}, BytesIO(b"err"))  # type: ignore[arg-type]


def test_send_with_retries_retries_retryable_status_then_raises_with_status():
    attempts = MagicMock(side_effect=[_http_error(503), _http_error(503), _http_error(503)])
    sleeps: list[float] = []
    with pytest.raises(HttpError) as caught:
        send_with_retries(attempts, method="GET", safe_url="u", retries=2, sleep=sleeps.append)
    assert attempts.call_count == 3
    assert len(sleeps) == 2
    assert caught.value.status_code == 503
    assert caught.value.body == "err"


def test_send_with_retries_does_not_retry_non_retryable_status():
    attempts = MagicMock(side_effect=_http_error(400))
    with pytest.raises(HttpError) as caught:
        send_with_retries(attempts, method="GET", safe_url="u", retries=3, sleep=lambda _: None)
    assert attempts.call_count == 1
    assert caught.value.status_code == 400


def test_send_with_retries_honours_retry_after_and_reports_retry():
    attempts = MagicMock(side_effect=[_http_error(429, {"Retry-After": "7"}), "ok"])
    seen: list[tuple[float, int]] = []
    sleeps: list[float] = []
    result = send_with_retries(
        attempts,
        method="GET",
        safe_url="u",
        retries=2,
        sleep=sleeps.append,
        before_retry=lambda _err, delay, attempt: seen.append((delay, attempt)),
    )
    assert result == "ok"
    assert sleeps == [7.0]
    assert seen == [(7.0, 0)]


def test_both_http_stacks_share_the_retryable_statuses():
    assert HttpClient().retryable_status_codes is DEFAULT_RETRYABLE_STATUS_CODES
    with patch("utils.binary_http.urlopen", side_effect=_http_error(502)) as urlopen:
        with pytest.raises(HttpError):
            download_bytes("https://x.test/f", retries=1, sleep=lambda _: None)
    assert urlopen.call_count == 2


def test_header_value_is_case_tolerant():
    assert header_value({"etag": ' "a" '}, "ETag") == '"a"'
    assert header_value({"Content-Type": "text/html"}, "Content-Type") == "text/html"
    assert header_value(None, "x") == ""
    assert header_value(object(), "x") == ""
