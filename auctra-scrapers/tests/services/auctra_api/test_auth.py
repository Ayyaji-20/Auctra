from __future__ import annotations

import pytest

from services.auctra_api import ApiClientConfig, format_bearer_authorization

CREDENTIAL = "ak_keyid0123456789abcdef.secret0123456789abcdefghijklmnop"


def test_accepts_raw_and_bearer_prefixed_credential():
    assert format_bearer_authorization(CREDENTIAL) == f"Bearer {CREDENTIAL}"
    assert format_bearer_authorization(f"Bearer {CREDENTIAL}") == f"Bearer {CREDENTIAL}"
    assert format_bearer_authorization(f"  bearer {CREDENTIAL}  ") == f"Bearer {CREDENTIAL}"


@pytest.mark.parametrize(
    "credential",
    ["", "   ", "not-a-token", "ak_missingsecret.", ".secret-only", "xx_keyid.secret"],
)
def test_rejects_malformed_credentials(credential):
    with pytest.raises(ValueError):
        format_bearer_authorization(credential)


def test_config_validates_credential_and_normalizes_base_url():
    config = ApiClientConfig(
        base_url="http://localhost:3000/",
        credential=CREDENTIAL,
    )
    assert config.normalized_base_url == "http://localhost:3000"
    assert config.authorization_header == f"Bearer {CREDENTIAL}"


@pytest.mark.parametrize(
    ("kwargs", "match"),
    [
        ({"base_url": "  "}, "base_url"),
        ({"timeout": 0}, "timeout"),
        ({"retries": -1}, "retries"),
        ({"credential": "bad"}, "credential"),
    ],
)
def test_config_rejects_invalid_values(kwargs, match):
    defaults = {"base_url": "http://localhost:3000", "credential": CREDENTIAL}
    with pytest.raises(ValueError, match=match):
        ApiClientConfig(**{**defaults, **kwargs})
