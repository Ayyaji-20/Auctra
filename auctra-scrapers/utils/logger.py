# Shared logger and secret redaction for scrapers.
from __future__ import annotations

import logging
import re
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

_SENSITIVE_QUERY_KEYS = frozenset(
    {
        "api_key",
        "apikey",
        "access_token",
        "token",
        "secret",
        "password",
        "authorization",
        "client_secret",
        "refresh_token",
        "x-amz-signature",
        "x-amz-security-token",
        "x-amz-credential",
        "awsaccesskeyid",
        "signature",
    }
)
_BEARER_RE = re.compile(r"(?i)(bearer\s+)\S+")
_SCRAPER_CREDENTIAL_RE = re.compile(r"\bak_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b")


def get_logger(name: str) -> logging.Logger:
    logger = logging.getLogger(name)

    if not logger.handlers:
        handler = logging.StreamHandler()

        formatter = logging.Formatter(
            "%(asctime)s | %(levelname)s | %(name)s | %(message)s"
        )

        handler.setFormatter(formatter)
        logger.addHandler(handler)
        logger.propagate = False

        logger.setLevel(logging.INFO)

    return logger


def redact_url(url: str) -> str:
    parsed = urlparse(url)
    if parsed.username is not None or parsed.password is not None:
        parsed = parsed._replace(netloc="REDACTED@" + parsed.netloc.rsplit("@", 1)[-1])

    redacted = []
    for key, value in parse_qsl(parsed.query, keep_blank_values=True):
        if key.lower() in _SENSITIVE_QUERY_KEYS:
            redacted.append((key, "REDACTED"))
        else:
            redacted.append((key, value))

    return urlunparse(parsed._replace(query=urlencode(redacted)))


def redact_secrets(text: str) -> str:
    redacted = _BEARER_RE.sub(r"\1REDACTED", text)
    return _SCRAPER_CREDENTIAL_RE.sub("ak_REDACTED.REDACTED", redacted)
