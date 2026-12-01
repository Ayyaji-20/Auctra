"""Tests for the stdlib HttpClient retry/backoff logic."""

import http.client
import logging
from email.message import Message
from io import BytesIO
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError as UrllibHTTPError, URLError

import pytest

from utils.http_client import HttpClient, HttpError, OversizedResponseError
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
    mock_response.__exit__ = MagicMock(return_value=False)
    mock_response.status = status
    def enter_response(*_args):
        # Each urlopen context represents a fresh response, even when this fake is reused.
        mock_response.read.side_effect = BytesIO(body).read
        return mock_response

    mock_response.read.side_effect = BytesIO(body).read
    mock_response.__enter__ = enter_response
    return mock_response


# Successful requests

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
def test_post_sends_form_data_urlencoded(mock_urlopen):
    mock_urlopen.return_value = _mock_urlopen_response(body=b"")

    client = HttpClient("https://api.example.com")
    client.post("/items", form_data={"iDisplayStart": 10, "bank_id": "Organisation/Bank Name"})

    request = mock_urlopen.call_args.args[0]
    assert request.get_header("Content-type") == "application/x-www-form-urlencoded; charset=UTF-8"
    assert request.data == b"iDisplayStart=10&bank_id=Organisation%2FBank+Name"


def test_post_rejects_body_and_form_data_together():
    client = HttpClient("https://api.example.com")
    with pytest.raises(ValueError, match="either body or form_data"):
        client.post("/items", body={"a": 1}, form_data={"a": "1"})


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


# Non-retryable failures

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


# Retry logic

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


# URL construction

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


@pytest.mark.parametrize("length", [None, "1", "invalid"])
def test_json_body_is_bounded_by_actual_bytes_and_closed(length):
    response = _mock_urlopen_response(body=b'{"value":"' + b'x' * 100000 + b'"}')
    response.headers = {"Content-Type": "application/json"}
    if length is not None:
        response.headers["Content-Length"] = length
    with patch("utils.http_client.urlopen", return_value=response), patch("utils.http_client.json.loads") as parse:
        with pytest.raises(OversizedResponseError):
            HttpClient("https://api.test", max_response_bytes=100).get("/large")
    parse.assert_not_called()
    response.__exit__.assert_called_once()
    assert all(call.args[0] <= 101 for call in response.read.call_args_list)


def test_large_html_error_is_truncated_closed_and_keeps_status():
    error = _make_urllib_http_error(503, "<html>" + "x" * 100000)
    stream = error.fp
    with patch("utils.http_client.urlopen", side_effect=error):
        with pytest.raises(HttpError) as caught:
            HttpClient("https://api.test", retries=0, diagnostic_max_bytes=64).get("/error")
    assert caught.value.status_code == 503
    assert caught.value.body.endswith("[truncated]")
    assert len(caught.value.body) <= 64 + len("\n[truncated]")
    assert stream.closed


def test_large_error_does_not_prevent_retry_then_success():
    error = _make_urllib_http_error(503, "x" * 100000)
    stream = error.fp
    response = _mock_urlopen_response(body=b'{"ok":true}')
    with patch("utils.http_client.urlopen", side_effect=[error, response]) as opening, patch("utils.http_client.time.sleep"):
        result = HttpClient("https://api.test", retries=1, diagnostic_max_bytes=32).get("/retry")
    assert result.body == {"ok": True}
    assert opening.call_count == 2
    assert stream.closed


def test_error_diagnostic_read_failure_keeps_http_status():
    error = _make_urllib_http_error(503)
    stream = error.fp
    error.read = MagicMock(side_effect=TimeoutError("diagnostic timeout"))
    with patch("utils.http_client.urlopen", side_effect=error):
        with pytest.raises(HttpError) as caught:
            HttpClient("https://api.test", retries=0).get("/retry")
    assert caught.value.status_code == 503
    assert "diagnostic unavailable" in caught.value.body
    assert stream.closed


@pytest.mark.parametrize("limit", [0, -1, True])
def test_http_response_limits_must_be_positive(limit):
    with pytest.raises(ValueError):
        HttpClient(max_response_bytes=limit)


_DROPPED_CONNECTION_ERRORS = [
    pytest.param(http.client.RemoteDisconnected("closed"), id="remote-disconnected"),
    pytest.param(ConnectionResetError("reset"), id="connection-reset"),
    pytest.param(http.client.IncompleteRead(b"partial"), id="incomplete-read"),
]


@pytest.mark.parametrize("error", _DROPPED_CONNECTION_ERRORS)
@patch("utils.http_client.time.sleep")
@patch("utils.http_client.urlopen")
def test_dropped_connection_is_retried(mock_urlopen, mock_sleep, error):
    mock_urlopen.side_effect = [error, _mock_urlopen_response(body=b'{"ok": true}')]

    response = HttpClient("https://api.example.com", retries=2).post("/batches", body={})

    assert response.body == {"ok": True}
    assert mock_urlopen.call_count == 2


@pytest.mark.parametrize("error", _DROPPED_CONNECTION_ERRORS)
@patch("utils.http_client.time.sleep")
@patch("utils.http_client.urlopen")
def test_dropped_connection_raises_http_error_after_retries(mock_urlopen, mock_sleep, error):
    mock_urlopen.side_effect = error

    with pytest.raises(HttpError) as caught:
        HttpClient("https://api.example.com", retries=1).get("/items")

    assert caught.value.status_code is None
    assert mock_urlopen.call_count == 2
