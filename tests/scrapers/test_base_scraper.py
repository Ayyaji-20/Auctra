from datetime import date
from io import BytesIO
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError as UrllibHTTPError

import pytest

from config.settings import Settings
from models.auction import Address, AuctionSubmission, PropertySubmission
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import ScrapeError
from utils.http_client import HttpResponse


def _mock_urlopen_response(status: int = 200, body: bytes = b"{}"):
    mock_response = MagicMock()
    mock_response.__exit__ = MagicMock(return_value=False)
    mock_response.status = status
    def enter_response(*_args):
        # Each urlopen context represents a fresh response, even when this fake is reused.
        mock_response.read.side_effect = BytesIO(body).read
        return mock_response

    mock_response.read.side_effect = BytesIO(body).read
    mock_response.__enter__ = enter_response
    return mock_response


class DummyScraper(BaseScraper):
    scraper_name = "bank_a"
    endpoint = "https://api.bank-a.example"

    def __init__(
        self,
        settings,
        auctions: list[AuctionSubmission] | None = None,
        *,
        fail_scrape: bool = False,
        fail_unexpected: bool = False,
    ):
        super().__init__(settings)
        self._auctions = auctions or []
        self._fail_scrape = fail_scrape
        self._fail_unexpected = fail_unexpected

    def parse_response(self, response: HttpResponse) -> list[AuctionSubmission]:
        if self._fail_scrape:
            raise ScrapeError("fetch failed")
        if self._fail_unexpected:
            raise RuntimeError("unexpected error")
        return self._auctions


def _make_submission() -> AuctionSubmission:
    return AuctionSubmission(
        source_name="bank_a",
        external_id="BANK-A-AUC-0001",
        bank_name="Bank A",
        property=PropertySubmission(
            property_type="RESIDENTIAL_APARTMENT",
            address=Address(
                line1="123 Main Road",
                city="Bengaluru",
                state="Karnataka",
            ),
            title="Test Property",
        ),
        reserve_price=100_000.0,
        auction_start_at=date(2026, 9, 15),
    )


@pytest.fixture
def sample_auction() -> AuctionSubmission:
    return _make_submission()


@patch("utils.http_client.urlopen")
def test_run_executes_fetch_and_returns_payload(mock_urlopen, settings, sample_auction):
    mock_urlopen.return_value = _mock_urlopen_response(body=b'{"ok": true}')
    scraper = DummyScraper(settings, auctions=[sample_auction])

    auctions = scraper.run()

    mock_urlopen.assert_called_once()
    assert len(auctions) == 1
    assert auctions[0].external_id == "BANK-A-AUC-0001"
    assert auctions[0].bank_name == "Bank A"


@patch("utils.http_client.urlopen")
def test_run_raises_scrape_error_from_parsing(mock_urlopen, settings):
    mock_urlopen.return_value = _mock_urlopen_response(body=b"{}")
    scraper = DummyScraper(settings, fail_scrape=True)

    with pytest.raises(ScrapeError, match="fetch failed"):
        scraper.run()


@patch("utils.http_client.time.sleep")
@patch("utils.http_client.urlopen")
def test_run_raises_scrape_error_from_http_failure(mock_urlopen, mock_sleep, settings):
    fp = BytesIO(b"internal error")
    mock_urlopen.side_effect = UrllibHTTPError(
        url="https://api.bank-a.example",
        code=500,
        msg="Internal Server Error",
        hdrs={},  # type: ignore[arg-type]
        fp=fp,  # type: ignore[arg-type]
    )
    scraper = DummyScraper(settings)

    with pytest.raises(ScrapeError, match="HTTP request failed"):
        scraper.run()

    assert mock_sleep.called


@patch("utils.http_client.urlopen")
def test_run_wraps_unexpected_errors_as_scrape_error(mock_urlopen, settings):
    mock_urlopen.return_value = _mock_urlopen_response(body=b"{}")
    scraper = DummyScraper(settings, fail_unexpected=True)

    with pytest.raises(ScrapeError, match="Scraper failed: bank_a"):
        scraper.run()


@patch("utils.http_client.urlopen")
def test_validate_rejects_non_auction_submission_objects(mock_urlopen, settings):
    mock_urlopen.return_value = _mock_urlopen_response(body=b"{}")

    class BadScraper(BaseScraper):
        scraper_name = "bank_a"
        endpoint = "https://api.bank-a.example"

        def parse_response(self, response):
            return ["not an AuctionSubmission"]  # type: ignore[list-item]

    scraper = BadScraper(settings)

    with pytest.raises(ScrapeError, match="AuctionSubmission objects"):
        scraper.run()


def test_missing_scraper_name_raises_not_implemented(settings):
    class NoNameScraper(BaseScraper):
        endpoint = "https://api.bank-a.example"
        def parse_response(self, response):
            return []

    with pytest.raises(NotImplementedError, match="scraper_name"):
        NoNameScraper(settings)


def test_missing_endpoint_raises_not_implemented(settings):
    class NoEndpointScraper(BaseScraper):
        scraper_name = "bank_a"
        def parse_response(self, response):
            return []

    with pytest.raises(NotImplementedError, match="endpoint"):
        NoEndpointScraper(settings)


def test_requires_api_key_fails_when_missing():
    class AuthRequiredScraper(BaseScraper):
        scraper_name = "bank_missing"
        endpoint = "https://api.bank-missing.example"
        requires_api_key = True

        def parse_response(self, response: HttpResponse) -> list[AuctionSubmission]:
            return []

    bare_settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)

    with pytest.raises(ScrapeError, match="API key required for scraper 'bank_missing'"):
        AuthRequiredScraper(bare_settings)


def test_requires_api_key_accepts_configured_key(settings):
    class AuthRequiredScraper(BaseScraper):
        scraper_name = "bank_a"
        endpoint = "https://api.bank-a.example"
        requires_api_key = True

        def parse_response(self, response: HttpResponse) -> list[AuctionSubmission]:
            return []

    scraper = AuthRequiredScraper(settings)
    assert scraper.api_key == "test-bank-a-key"
    assert scraper.build_headers() == {"Authorization": "Bearer test-bank-a-key"}


@patch("utils.http_client.urlopen")
def test_fetch_uses_build_params_for_query_string(mock_urlopen, settings):
    mock_urlopen.return_value = _mock_urlopen_response(body=b"{}")

    class ParamsScraper(BaseScraper):
        scraper_name = "bank_a"
        endpoint = "https://api.bank-a.example"

        def build_params(self):
            return {"page": 1, "active": True}

        def parse_response(self, response: HttpResponse) -> list[AuctionSubmission]:
            return []

    ParamsScraper(settings).fetch("/listings")

    request = mock_urlopen.call_args.args[0]
    assert request.full_url == "https://api.bank-a.example/listings?page=1&active=True"


@patch("utils.http_client.urlopen")
def test_fetch_post_uses_build_payload_for_body(mock_urlopen, settings):
    mock_urlopen.return_value = _mock_urlopen_response(body=b"{}")

    class BodyScraper(BaseScraper):
        scraper_name = "bank_a"
        endpoint = "https://api.bank-a.example"

        def build_payload(self):
            return {"query": "auctions"}

        def parse_response(self, response: HttpResponse) -> list[AuctionSubmission]:
            return []

    BodyScraper(settings).fetch("/search", method="POST")

    request = mock_urlopen.call_args.args[0]
    assert request.get_header("Content-type") == "application/json"
    assert b'"query"' in request.data


@patch("utils.http_client.urlopen")
def test_fetch_post_sends_form_data_instead_of_payload(mock_urlopen, settings):
    mock_urlopen.return_value = _mock_urlopen_response(body=b"{}")

    class FormScraper(BaseScraper):
        scraper_name = "bank_a"
        endpoint = "https://api.bank-a.example"

        def build_payload(self):
            return {"ignored": True}

        def parse_response(self, response: HttpResponse) -> list[AuctionSubmission]:
            return []

    FormScraper(settings).fetch("/search", method="POST", form_data={"iDisplayStart": "20"})

    request = mock_urlopen.call_args.args[0]
    assert request.get_header("Content-type") == "application/x-www-form-urlencoded; charset=UTF-8"
    assert request.data == b"iDisplayStart=20"


def test_per_scraper_rate_limit_is_applied(settings):
    tuned = Settings(
        scraper_request_delay_seconds=1.0,
        bank_a_api_key="test-bank-a-key",
        bank_a_request_delay_seconds=0.2,
        _env_file=None,
    )
    scraper = DummyScraper(tuned)
    assert scraper.rate_limiter.delay == pytest.approx(0.2)
