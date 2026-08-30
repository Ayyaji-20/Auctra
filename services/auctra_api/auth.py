from __future__ import annotations

_KEY_ID_PREFIX = "ak_"
_BEARER_PREFIX = "bearer "
_EXPECTED = "ak_<keyId>.<secret>"


def format_bearer_authorization(credential: str) -> str:
    """Build the Authorization header from `ak_<keyId>.<secret>`, with or without `Bearer`."""
    token = credential.strip()
    if not token:
        raise ValueError("Scraper credential must not be empty")

    if token.lower().startswith(_BEARER_PREFIX):
        token = token[len(_BEARER_PREFIX) :].strip()

    key_id, separator, secret = token.partition(".")
    if not separator or not secret or not key_id.startswith(_KEY_ID_PREFIX):
        raise ValueError(
            f"Scraper credential must be {_EXPECTED} or Bearer {_EXPECTED}"
        )

    return f"Bearer {key_id}.{secret}"
