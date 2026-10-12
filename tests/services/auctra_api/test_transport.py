from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError

import pytest

from services.auctra_api.errors import ApiTransportError
from services.auctra_api.transport import ApiTransport


def test_large_html_error_preserves_retryable_api_classification(api_config):
    error = HTTPError("https://api.test", 503, "busy", None, BytesIO(b"<html>" + b"x" * 100000))
    stream = error.fp
    with patch("utils.http_client.urlopen", side_effect=error):
        with pytest.raises(ApiTransportError) as caught:
            ApiTransport(api_config).get("/status", context="test")
    assert caught.value.status_code == 503
    assert caught.value.retryable
    assert stream.closed
