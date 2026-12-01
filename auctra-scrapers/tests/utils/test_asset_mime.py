"""Tests for asset MIME and filename inference."""

import pytest

from utils.asset_mime import (
    filename_from_url,
    infer_document_mime,
    infer_photo_mime,
)


@pytest.mark.parametrize(
    ("url", "fallback", "expected"),
    [
        ("https://cdn.example.com/docs/notice.pdf", "fallback.pdf", "notice.pdf"),
        ("https://cdn.example.com/", "fallback.pdf", "fallback.pdf"),
    ],
)
def test_filename_from_url(url, fallback, expected):
    assert filename_from_url(url, fallback=fallback) == expected


@pytest.mark.parametrize(
    ("filename", "expected"),
    [
        ("notice.pdf", "application/pdf"),
        ("notice.PDF", "application/pdf"),
        ("unknown.bin", "application/pdf"),
    ],
)
def test_infer_document_mime(filename, expected):
    assert infer_document_mime(filename) == expected


@pytest.mark.parametrize(
    ("filename", "expected"),
    [
        ("photo.jpg", "image/jpeg"),
        ("photo.jpeg", "image/jpeg"),
        ("photo.png", "image/png"),
        ("photo.webp", "image/webp"),
        ("photo.unknown", "image/jpeg"),
    ],
)
def test_infer_photo_mime(filename, expected):
    assert infer_photo_mime(filename) == expected
