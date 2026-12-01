from __future__ import annotations

import json
from io import BytesIO
from unittest.mock import MagicMock
from urllib.error import HTTPError as UrllibHTTPError

import pytest

from services.auctra_api import ApiClientConfig
from utils.json_types import JsonObject

BASE_URL = "http://localhost:3000"
CREDENTIAL = "ak_keyid0123456789abcdef.secret0123456789abcdefghijklmnop"


@pytest.fixture
def api_config() -> ApiClientConfig:
    return ApiClientConfig(
        base_url=BASE_URL,
        credential=CREDENTIAL,
        retries=0,
    )


def success_envelope(data: JsonObject) -> bytes:
    return json.dumps(
        {"success": True, "data": data, "meta": {"requestId": "req-ok"}}
    ).encode()


def error_body(
    code: str,
    message: str,
    *,
    retryable: bool = False,
    request_id: str = "req-err",
) -> str:
    return json.dumps(
        {
            "success": False,
            "error": {
                "code": code,
                "message": message,
                "retryable": retryable,
                "details": [],
            },
            "meta": {"requestId": request_id},
        }
    )


def json_response(status: int, body: bytes) -> MagicMock:
    response = MagicMock()
    response.__exit__ = MagicMock(return_value=False)
    response.status = status
    def enter_response(*_args):
        # Each urlopen context represents a fresh response, even when this fake is reused.
        response.read.side_effect = BytesIO(body).read
        return response

    response.read.side_effect = BytesIO(body).read
    response.__enter__ = enter_response
    response.headers = {"Content-Type": "application/json"}
    return response


def http_error(status: int, body: str) -> UrllibHTTPError:
    return UrllibHTTPError(  # type: ignore[arg-type]
        url=f"{BASE_URL}/api/v1/ingestion/runs",
        code=status,
        msg="",
        hdrs=None,
        fp=BytesIO(body.encode()),
    )
