from __future__ import annotations

import io
import zipfile

import pytest

from scrapers.base.exceptions import ScrapeError
from scrapers.sources.c1_bankeauction import documents
from scrapers.sources.c1_bankeauction.documents import (
    NoticeError,
    NoticeUnavailable,
    extract_notice_pdfs,
)
from tests.scrapers.sources.c1_bankeauction.helpers import FakeSite, fake_scraper
from utils.http_client import HttpError

PDF = b"%PDF-1.5\n%fake notice\n"


def make_zip(files: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def test_extracts_every_pdf_like_a_real_nit():
    bundle = extract_notice_pdfs(
        make_zip(
            {
                "notice.pdf": PDF,
                "newspaper - page-36.pdf": PDF + b"page",
                "Corrigendum for Agar Malwa_45.pdf": PDF + b"fix",
            }
        )
    )
    assert [f.filename for f in bundle.files] == [
        "notice.pdf",
        "newspaper - page-36.pdf",
        "Corrigendum for Agar Malwa_45.pdf",
    ]
    assert bundle.files[0].data == PDF
    assert bundle.skipped == []


def test_skips_files_that_are_not_real_pdfs():
    bundle = extract_notice_pdfs(
        make_zip({"photo.jpg": b"\xff\xd8", "fake.pdf": b"<html>", "real.pdf": PDF})
    )
    assert [f.filename for f in bundle.files] == ["real.pdf"]
    assert bundle.skipped == ["photo.jpg: not a PDF", "fake.pdf: not a real PDF"]


def test_ignores_folder_paths_inside_the_zip():
    bundle = extract_notice_pdfs(make_zip({"../../etc/notice.pdf": PDF}))
    assert bundle.files[0].filename == "notice.pdf"
    assert bundle.files[0].member == "../../etc/notice.pdf"


def test_rejects_the_sites_html_error_page():
    with pytest.raises(NoticeError, match="Unauthorize Access"):
        extract_notice_pdfs(b'<h3 style="color:red;">Invalid: Unauthorize Access</h3>')


def test_rejects_a_broken_zip():
    with pytest.raises(NoticeError, match="broken zip"):
        extract_notice_pdfs(b"PK\x03\x04not really a zip")


def test_skips_a_pdf_over_the_auctra_limit(monkeypatch):
    monkeypatch.setattr(documents, "MAX_PDF_BYTES", 10)
    bundle = extract_notice_pdfs(make_zip({"big.pdf": PDF + b"x" * 100, "small.pdf": PDF[:9]}))
    assert [f.filename for f in bundle.files] == ["small.pdf"]
    assert bundle.skipped == ["big.pdf: larger than 10 bytes"]


def test_rejects_a_zip_bomb(monkeypatch):
    monkeypatch.setattr(documents, "MAX_TOTAL_UNCOMPRESSED", 1000)
    with pytest.raises(NoticeError, match="expands beyond"):
        extract_notice_pdfs(make_zip({"bomb.pdf": PDF + b"\0" * 5000}))


def test_rejects_too_many_files(monkeypatch):
    monkeypatch.setattr(documents, "MAX_FILES", 2)
    with pytest.raises(NoticeError, match="3 files"):
        extract_notice_pdfs(make_zip({f"{i}.pdf": PDF for i in range(3)}))


def test_fetch_notice_sends_the_detail_page_as_referer(settings):
    scraper = fake_scraper(settings, FakeSite([]))
    calls = {}

    def fake_download(url, *, headers, timeout, max_bytes):
        calls.update(url=url, headers=headers, max_bytes=max_bytes)
        return make_zip({"notice.pdf": PDF})

    scraper.download = fake_download
    bundle = scraper.fetch_notice(
        "https://www.bankeauctions.com/public/uploads/event_auction/abc.zip", "https://www.bankeauctions.com/immovable-commerical-bhavnagar-240756"
    )

    assert calls["headers"]["Referer"] == "https://www.bankeauctions.com/immovable-commerical-bhavnagar-240756"
    assert calls["max_bytes"] == documents.MAX_ZIP_BYTES
    assert [f.filename for f in bundle.files] == ["notice.pdf"]


def test_fetch_notice_turns_failures_into_scrape_errors(settings):
    scraper = fake_scraper(settings, FakeSite([]))

    def refused(url, **kwargs):
        return b"<h3>Invalid: Unauthorize Access</h3>"

    scraper.download = refused
    with pytest.raises(ScrapeError, match="unusable"):
        scraper.fetch_notice("https://example.test/x.zip", "1")

    def failing(url, **kwargs):
        raise HttpError("GET x.zip failed with HTTP 404")

    scraper.download = failing
    with pytest.raises(ScrapeError, match="download failed"):
        scraper.fetch_notice("https://example.test/x.zip", "1")


@pytest.mark.parametrize(
    ("error", "transient"),
    [
        (HttpError("gone", status_code=404), False),
        (HttpError("busy", status_code=503), True),
        (HttpError("rate limited", status_code=429), True),
        (HttpError("connection reset"), True),
    ],
)
def test_fetch_notice_says_whether_a_failure_is_worth_retrying(settings, error, transient):
    scraper = fake_scraper(settings, FakeSite([]))

    def failing(url, **kwargs):
        raise error

    scraper.download = failing
    with pytest.raises(NoticeUnavailable) as caught:
        scraper.fetch_notice("https://example.test/x.zip", "1")
    assert caught.value.transient is transient


def test_an_unusable_zip_is_never_worth_retrying(settings):
    scraper = fake_scraper(settings, FakeSite([]))
    scraper.download = lambda url, **kwargs: b"<h3>Invalid: Unauthorize Access</h3>"
    with pytest.raises(NoticeUnavailable) as caught:
        scraper.fetch_notice("https://example.test/x.zip", "1")
    assert caught.value.transient is False


def test_total_size_is_counted_from_the_bytes_actually_read(monkeypatch):
    monkeypatch.setattr(documents, "MAX_TOTAL_UNCOMPRESSED", len(PDF) * 2 + 4)
    with pytest.raises(NoticeError, match="expands beyond"):
        extract_notice_pdfs(make_zip({"a.pdf": PDF + b"x" * 3, "b.pdf": PDF + b"x" * 3, "c.pdf": PDF}))
