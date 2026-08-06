"""Tests for the stdlib HttpClient retry/backoff logic."""

from io import BytesIO
from unittest.mock import MagicMock, call, patch
from urllib.error import HTTPError as UrllibHTTPError
from urllib.error import URLError

import pytest

from utils.http_client import DEFAULT_RETRYABLE_STATUS_CODES, HttpClient, HttpError


def _make_urllib_http_error(code: int, body: str = "") -> UrllibHTTPError:
    fp = BytesIO(body.encode())
    return UrllibHTTPError(url="http://example.com", code=code, msg="", hdrs={}, fp=fp)  # type: ignore[arg-type]


def _mock_urlopen_response(status: int = 200, body: bytes = b"{}"):
    mock_response = MagicMock()
    mock_response.__enter__ = lambda s: s
    mock_response.__exit__ = MagicMock(return_value=False)
    mock_response.status = status
    mock_response.read.return_value = body
    return mock_response


# ---------------------------------------------------------------------------
# Successful requests
# ---------------------------------------------------------------------------

@patch("utils.http_client.urlopen")
def test_get_returns_parsed_json(mock_urlopen):
    mock_urlopen.return_value = _mock_urlopen_response(body=b'{"key": "value"}')

    client = HttpClient("https://api.example.com")
    response = client.get("/items")

    assert response.status_code == 200
    assert response.body == {"key": "value"}


@patch("utils.http_client.urlopen")
def test_post_sends_json_body_and_content_type(mock_urlopen):
    mock_urlopen.return_value = _mock_urlopen_response(body=b"")

    client = HttpClient("https://api.example.com")
    client.post("/items", body={"title": "test"})

    request = mock_urlopen.call_args.args[0]
    assert request.get_header("Content-type") == "application/json"
    assert b'"title"' in request.data


@patch("utils.http_client.urlopen")
def test_default_headers_are_merged_into_every_request(mock_urlopen):
    mock_urlopen.return_value = _mock_urlopen_response(body=b"")

    client = HttpClient(
        "https://api.example.com",
        default_headers={"X-Api-Key": "secret"},
    )
    client.get("/items")

    request = mock_urlopen.call_args.args[0]
    assert request.get_header("X-api-key") == "secret"


# ---------------------------------------------------------------------------
# Non-retryable failures
# ---------------------------------------------------------------------------

@patch("utils.http_client.urlopen")
def test_non_retryable_http_error_raises_immediately(mock_urlopen):
    mock_urlopen.side_effect = _make_urllib_http_error(400, "bad request")

    client = HttpClient("https://api.example.com", retries=3)

    with pytest.raises(HttpError) as exc_info:
        client.get("/items")

    assert exc_info.value.status_code == 400
    assert mock_urlopen.call_count == 1  # no retry


# ---------------------------------------------------------------------------
# Retry logic
# ---------------------------------------------------------------------------

@patch("utils.http_client.time.sleep")
@patch("utils.http_client.urlopen")
def test_retryable_http_error_retries_then_raises(mock_urlopen, mock_sleep):
    mock_urlopen.side_effect = _make_urllib_http_error(503, "service unavailable")

    client = HttpClient("https://api.example.com", retries=2)

    with pytest.raises(HttpError) as exc_info:
        client.get("/items")

    assert exc_info.value.status_code == 503
    assert mock_urlopen.call_count == 3  # initial + 2 retries
    assert mock_sleep.call_count == 2


@patch("utils.http_client.time.sleep")
@patch("utils.http_client.urlopen")
def test_network_error_retries_then_raises(mock_urlopen, mock_sleep):
    mock_urlopen.side_effect = URLError("connection refused")

    client = HttpClient("https://api.example.com", retries=2)

    with pytest.raises(HttpError):
        client.get("/items")

    assert mock_urlopen.call_count == 3
    assert mock_sleep.call_count == 2


@patch("utils.http_client.time.sleep")
@patch("utils.http_client.urlopen")
def test_succeeds_on_retry_after_transient_failure(mock_urlopen, mock_sleep):
    ok_response = _mock_urlopen_response(body=b'{"ok": true}')
    mock_urlopen.side_effect = [
        _make_urllib_http_error(503),
        ok_response,
    ]

    client = HttpClient("https://api.example.com", retries=2)
    response = client.get("/items")

    assert response.body == {"ok": True}
    assert mock_urlopen.call_count == 2
    assert mock_sleep.call_count == 1


# ---------------------------------------------------------------------------
# URL construction
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "base_url, path, expected",
    [
        ("https://api.example.com", "/items", "https://api.example.com/items"),
        ("https://api.example.com/", "/items", "https://api.example.com/items"),
        ("https://api.example.com", "items", "https://api.example.com/items"),
        ("https://api.example.com", "", "https://api.example.com"),
    ],
)
@patch("utils.http_client.urlopen")
def test_url_construction(mock_urlopen, base_url, path, expected):
    mock_urlopen.return_value = _mock_urlopen_response(body=b"")

    HttpClient(base_url).get(path)

    request = mock_urlopen.call_args.args[0]
    assert request.full_url == expected
