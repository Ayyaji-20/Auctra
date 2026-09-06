"""Tests for the stdlib HttpClient retry/backoff logic."""

import logging
from email.message import Message
from io import BytesIO
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError as UrllibHTTPError
from urllib.error import URLError

import pytest

from utils.http_client import HttpClient, HttpError
from utils.logger import redact_url


def _make_urllib_http_error(
    code: int,
    body: str = "",
    headers: dict[str, str] | None = None,
) -> UrllibHTTPError:
    fp = BytesIO(body.encode())
    hdrs = Message()
    for key, value in (headers or {}).items():
        hdrs[key] = value
    return UrllibHTTPError(url="http://example.com", code=code, msg="", hdrs=hdrs, fp=fp)  # type: ignore[arg-type]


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
    assert response.text == '{"key": "value"}'


@patch("utils.http_client.urlopen")
def test_html_response_keeps_text_without_parsing_json(mock_urlopen):
    html = b"<html><body>listing</body></html>"
    mock_response = _mock_urlopen_response(body=html)
    mock_response.headers = {"Content-Type": "text/html"}
    mock_urlopen.return_value = mock_response

    response = HttpClient("https://www.example.com").get("/page")

    assert response.status_code == 200
    assert response.text == html.decode()
    assert response.body is None


@patch("utils.http_client.urlopen")
def test_invalid_json_content_type_raises_without_retry(mock_urlopen):
    mock_response = _mock_urlopen_response(body=b"not-json")
    mock_response.headers = {"Content-Type": "application/json"}
    mock_urlopen.return_value = mock_response

    client = HttpClient("https://api.example.com", retries=2)

    with pytest.raises(HttpError, match="invalid JSON"):
        client.get("/items")

    assert mock_urlopen.call_count == 1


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


@pytest.mark.parametrize("status_code", [401, 403])
@patch("utils.http_client.urlopen")
def test_auth_failure_does_not_retry(mock_urlopen, status_code):
    mock_urlopen.side_effect = _make_urllib_http_error(status_code, "denied")

    client = HttpClient("https://api.example.com", retries=3)

    with pytest.raises(HttpError) as exc_info:
        client.get("/items")

    assert exc_info.value.status_code == status_code
    assert mock_urlopen.call_count == 1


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
def test_on_retry_called_for_source_http_retries(mock_urlopen, mock_sleep):
    mock_urlopen.side_effect = [
        _make_urllib_http_error(503, "service unavailable"),
        _mock_urlopen_response(body=b'{"ok": true}'),
    ]
    retry_count = 0

    def on_retry() -> None:
        nonlocal retry_count
        retry_count += 1

    client = HttpClient("https://api.example.com", retries=2, on_retry=on_retry)
    response = client.get("/items")

    assert response.status_code == 200
    assert mock_urlopen.call_count == 2
    assert retry_count == 1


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


@patch("utils.http_client.time.sleep")
@patch("utils.http_client.urlopen")
def test_timeout_retries_then_raises(mock_urlopen, mock_sleep):
    mock_urlopen.side_effect = TimeoutError("timed out")

    client = HttpClient("https://api.example.com", retries=2)

    with pytest.raises(HttpError, match="timed out"):
        client.get("/items")

    assert mock_urlopen.call_count == 3
    assert mock_sleep.call_count == 2


@patch("utils.http_client.time.sleep")
@patch("utils.http_client.urlopen")
def test_429_respects_retry_after_then_succeeds(mock_urlopen, mock_sleep):
    ok_response = _mock_urlopen_response(body=b'{"ok": true}')
    mock_urlopen.side_effect = [
        _make_urllib_http_error(429, "slow down", headers={"Retry-After": "5"}),
        ok_response,
    ]

    client = HttpClient("https://api.example.com", retries=2)
    response = client.get("/items")

    assert response.body == {"ok": True}
    mock_sleep.assert_called_once_with(5.0)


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


def test_http_client_rejects_invalid_timeout_and_retries():
    with pytest.raises(ValueError, match="timeout"):
        HttpClient(timeout=0)
    with pytest.raises(ValueError, match="retries"):
        HttpClient(retries=-1)


@patch("utils.http_client.urlopen")
def test_http_error_omits_body_and_redacts_query_secrets(mock_urlopen):
    mock_urlopen.side_effect = _make_urllib_http_error(
        401,
        '{"token":"response-secret"}',
    )

    client = HttpClient("https://api.example.com", retries=0)

    with pytest.raises(HttpError) as exc_info:
        client.get("/items?api_key=super-secret")

    message = str(exc_info.value)
    assert "super-secret" not in message
    assert "response-secret" not in message
    assert "HTTP 401" in message
    assert exc_info.value.body == '{"token":"response-secret"}'


@patch("utils.http_client.time.sleep")
@patch("utils.http_client.urlopen")
def test_retry_log_redacts_url_secrets(mock_urlopen, mock_sleep, caplog):
    mock_urlopen.side_effect = [
        _make_urllib_http_error(503),
        _mock_urlopen_response(body=b'{"ok": true}'),
    ]

    client = HttpClient("https://api.example.com", retries=2)

    with caplog.at_level(logging.WARNING):
        client.get("/items?api_key=super-secret")

    assert "super-secret" not in caplog.text


def test_redact_url_masks_sensitive_query_params():
    redacted = redact_url("https://api.example.com/items?api_key=secret&page=1")
    assert "secret" not in redacted
    assert "page=1" in redacted
    assert "api_key=REDACTED" in redacted
