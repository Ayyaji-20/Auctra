from __future__ import annotations

import logging
from unittest.mock import MagicMock, patch

import pytest

from ingestion.assets import RecordAssetUploader
from models.auction import Address, AuctionSubmission, DocumentRef, PropertySubmission
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.c1_bankeauction.assets import is_notice_zip, upload_assets
from scrapers.sources.c1_bankeauction.documents import NoticeBundle, NoticeFile
from services.auctra_api import AssetCompleteResult
from tests.ingestion.assets.conftest import pending_mint_result
from utils.binary_http import HeadEtagResult

RECORD_KEY = "C1BANKEAUCTION:243272"
ZIP_A = "https://www.bankeauctions.com/public/uploads/event_auction/a.zip"
ZIP_B = "https://www.bankeauctions.com/public/uploads/event_auction/b.zip"
PHOTO = "https://www.bankeauctions.com/photo.jpg"
LOGGER = logging.getLogger("test.c1.assets")


def notice(url: str) -> DocumentRef:
    return DocumentRef(document_type="NOTICE", source_url=url, source_document_id=url)


def auction(*documents: DocumentRef) -> AuctionSubmission:
    record = AuctionSubmission(
        source_name="C1_BANKEAUCTION",
        external_id="243272",
        bank_name="Sample Bank",
        property=PropertySubmission(property_type="OTHER", address=Address(city="Guntur")),
        source_url="https://www.bankeauctions.com/immovable-flat-pune-242073",
    )
    record.documents = list(documents)
    return record


def pdf(name: str) -> NoticeFile:
    return NoticeFile(filename=name, member=name, data=b"%PDF-1.5 " + name.encode())


class FakeFetcher:
    def __init__(self, bundles: dict[str, NoticeBundle | Exception]):
        self.bundles = bundles
        self.calls: list[tuple[str, str]] = []

    def fetch_notice(self, zip_url: str, referer_url: str) -> NoticeBundle:
        self.calls.append((zip_url, referer_url))
        result = self.bundles[zip_url]
        if isinstance(result, Exception):
            raise result
        return result


@pytest.fixture
def service():
    service = MagicMock()

    def mint(request, *, idempotency_key):
        return pending_mint_result(
            asset_id=f"asset-{request['originalFilename']}",
            storage_bucket="auctra-ingestion",
            storage_key=f"ingestion/c1/{request['originalFilename']}",
            content_type=request["mimeType"],
        )

    def complete(request, *, idempotency_key):
        name = request["assetId"].removeprefix("asset-")
        return AssetCompleteResult(
            asset_id=request["assetId"],
            storage_bucket="auctra-ingestion",
            storage_key=f"ingestion/c1/{name}",
            status="COMPLETED",
            byte_size=request["byteSize"],
            checksum_sha256=request["checksumSha256"],
            completed_at="2026-10-21T08:31:00Z",
        )

    service.mint_asset_upload_url.side_effect = mint
    service.complete_asset_upload.side_effect = complete
    return service


@pytest.fixture(autouse=True)
def network():
    with patch(
        "ingestion.assets.uploader.head_etag",
        return_value=HeadEtagResult(skipped=False, etag=None, status_code=200),
    ), patch(
        "ingestion.assets.uploader.download_bytes", return_value=b"\xff\xd8photo"
    ) as download, patch("ingestion.assets.uploader.put_bytes", return_value=200):
        yield download


def run(record, fetcher, service):
    return upload_assets(
        record,
        record_key=RECORD_KEY,
        uploader=RecordAssetUploader(service, "run-1"),
        fetcher=fetcher,
        logger=LOGGER,
    )


def test_each_pdf_in_the_zip_becomes_its_own_stored_notice(service, network):
    fetcher = FakeFetcher({ZIP_A: NoticeBundle(files=[pdf("notice.pdf"), pdf("paper.pdf")])})
    photo = DocumentRef(document_type="PHOTO", source_url=PHOTO)

    result = run(auction(notice(ZIP_A), photo), fetcher, service)

    assert fetcher.calls == [(ZIP_A, "https://www.bankeauctions.com/immovable-flat-pune-242073")]
    names = [d.original_filename for d in result.documents]
    assert names == ["notice.pdf", "paper.pdf", "photo.jpg"]
    assert all(d.storage is not None for d in result.documents)
    first = result.documents[0]
    assert first.document_type == "NOTICE"
    assert first.mime_type == "application/pdf"
    assert first.source_document_id == f"{ZIP_A}#notice.pdf"
    # the shared uploader downloaded only the photo, never the zip
    assert [c.args[0] for c in network.call_args_list] == [PHOTO]


def test_a_blocked_zip_skips_only_the_notices(service, caplog):
    fetcher = FakeFetcher({ZIP_A: ScrapeError("NIT unusable: Unauthorize Access")})
    photo = DocumentRef(document_type="PHOTO", source_url=PHOTO)

    with caplog.at_level(logging.WARNING):
        result = run(auction(notice(ZIP_A), photo), fetcher, service)

    assert [d.document_type for d in result.documents] == ["PHOTO"]
    assert "NIT skipped" in caplog.text


def test_a_file_name_repeated_in_two_zips_is_uploaded_once(service):
    fetcher = FakeFetcher(
        {
            ZIP_A: NoticeBundle(files=[pdf("notice.pdf")]),
            ZIP_B: NoticeBundle(files=[pdf("notice.pdf"), pdf("corrigendum.pdf")]),
        }
    )

    result = run(auction(notice(ZIP_A), notice(ZIP_B)), fetcher, service)

    assert [d.original_filename for d in result.documents] == ["notice.pdf", "corrigendum.pdf"]
    assert service.mint_asset_upload_url.call_count == 2


def test_an_auctra_upload_error_is_not_swallowed(service):
    service.mint_asset_upload_url.side_effect = ScrapeError("mint failed")
    fetcher = FakeFetcher({ZIP_A: NoticeBundle(files=[pdf("notice.pdf")])})

    with pytest.raises(ScrapeError, match="mint failed"):
        run(auction(notice(ZIP_A)), fetcher, service)


def test_only_notice_zips_are_handled_by_c1():
    assert is_notice_zip(notice(ZIP_A))
    assert is_notice_zip(notice(ZIP_A.replace(".zip", ".ZIP?v=1")))
    assert not is_notice_zip(notice("https://site.example/notice.pdf"))
    assert not is_notice_zip(DocumentRef(document_type="PHOTO", source_url=ZIP_A))
