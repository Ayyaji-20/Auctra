from __future__ import annotations

from io import BytesIO
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError, URLError

import pytest

from utils.binary_http import download_bytes, put_bytes
from utils.http_client import HttpError


def _response_mock(*, status: int, body: bytes) -> MagicMock:
    response = MagicMock()
    response.status = status
    response.read.return_value = body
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
