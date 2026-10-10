from __future__ import annotations

from io import BytesIO
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError, URLError

import pytest

from utils.binary_http import download_bytes, head_etag, put_bytes
from utils.http_client import HttpError


def _response_mock(*, status: int, body: bytes, headers: dict[str, str] | None = None) -> MagicMock:
    response = MagicMock()
    response.status = status
    response.read.return_value = body
    response.headers = headers or {}
    response.__enter__.return_value = response
    response.__exit__.return_value = None
    return response


def test_download_bytes_retries_transient_http_error():
    http_error = HTTPError(
        url="https://example.test/file.jpg",
        code=503,
        msg="Service Unavailable",
        hdrs=None,
        fp=BytesIO(b"busy"),
    )
    with patch("utils.binary_http.urlopen") as urlopen:
        urlopen.side_effect = [
            http_error,
            _response_mock(status=200, body=b"payload"),
        ]
        with patch("utils.binary_http.time.sleep"):
            payload = download_bytes("https://example.test/file.jpg", retries=1)

    assert payload == b"payload"
    assert urlopen.call_count == 2


def test_download_bytes_raises_after_retries_exhausted():
    with patch("utils.binary_http.urlopen") as urlopen:
        urlopen.side_effect = TimeoutError("timed out")
        with patch("utils.binary_http.time.sleep"):
            with pytest.raises(HttpError, match="after 2 attempt"):
                download_bytes("https://example.test/file.jpg", retries=1)


def test_put_bytes_retries_transport_error():
    with patch("utils.binary_http.urlopen") as urlopen:
        urlopen.side_effect = [
            URLError("reset"),
            _response_mock(status=200, body=b""),
        ]
        with patch("utils.binary_http.time.sleep"):
            status = put_bytes(
                "https://example.test/upload",
                b"data",
                headers={"Content-Type": "image/jpeg"},
                retries=1,
            )

    assert status == 200


def test_head_etag_strips_quotes():
    with patch("utils.binary_http.urlopen") as urlopen:
        urlopen.return_value = _response_mock(
            status=200,
            body=b"",
            headers={"ETag": '"6f5c2762564465347a8e81fb941445d7"'},
        )
        result = head_etag("https://cdn.example.test/648413.jpg")

    assert result.skipped is False
    assert result.etag == "6f5c2762564465347a8e81fb941445d7"


def test_head_etag_reads_lowercase_header():
    with patch("utils.binary_http.urlopen") as urlopen:
        urlopen.return_value = _response_mock(
            status=200,
            body=b"",
            headers={"etag": '"abc123"'},
        )
        result = head_etag("https://cdn.example.test/648413.jpg")

    assert result.etag == "abc123"


def test_head_etag_skips_forbidden_file():
    http_error = HTTPError(
        url="https://cdn.example.test/gone.jpg",
        code=403,
        msg="Forbidden",
        hdrs=None,
        fp=BytesIO(b"denied"),
    )
    with patch("utils.binary_http.urlopen", side_effect=http_error):
        result = head_etag("https://cdn.example.test/gone.jpg")

    assert result.skipped is True
    assert result.status_code == 403
    assert result.etag is None


def test_download_bytes_rejects_oversized_content_length():
    from utils.binary_http import OversizedAssetError
    with patch("utils.binary_http.urlopen") as urlopen:
        response = MagicMock()
        response.status = 200
        response.headers = {"Content-Length": "15"}
        response.__enter__.return_value = response
        response.__exit__.return_value = None
        urlopen.return_value = response

        with pytest.raises(OversizedAssetError, match="Content-Length 15 exceeds limit 10"):
            download_bytes("https://example.test/file.jpg", max_bytes=10)


def test_download_bytes_rejects_oversized_body_without_content_length():
    from utils.binary_http import OversizedAssetError
    with patch("utils.binary_http.urlopen") as urlopen:
        response = MagicMock()
        response.status = 200
        response.headers = {}
        response.read.side_effect = [b"0123456789", b"1", b""]
        response.__enter__.return_value = response
        response.__exit__.return_value = None
        urlopen.return_value = response

        with pytest.raises(OversizedAssetError, match="Downloaded bytes exceeded limit 10"):
            download_bytes("https://example.test/file.jpg", max_bytes=10)
