from io import BytesIO
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError as UrllibHTTPError

import pytest

from config.settings import Settings
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import FetchError, ScrapeError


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


@patch("utils.http_client.time.sleep")
@patch("utils.http_client.urlopen")
def test_fetch_raises_scrape_error_from_http_failure(mock_urlopen, mock_sleep, settings):
    fp = BytesIO(b"internal error")
    mock_urlopen.side_effect = UrllibHTTPError(
        url="https://api.bank-a.example",
        code=500,
        msg="Internal Server Error",
        hdrs={},  # type: ignore[arg-type]
        fp=fp,  # type: ignore[arg-type]
    )

    with pytest.raises(ScrapeError, match="HTTP request failed") as caught:
        DummyScraper(settings).fetch()

    assert mock_sleep.called
    assert isinstance(caught.value, FetchError)
    assert caught.value.status_code == 500


@patch("utils.http_client.urlopen")
def test_fetch_keeps_404_status(mock_urlopen, settings):
    mock_urlopen.side_effect = UrllibHTTPError(
        url="https://api.bank-a.example",
        code=404,
        msg="Not Found",
        hdrs={},  # type: ignore[arg-type]
        fp=BytesIO(b"gone"),  # type: ignore[arg-type]
    )

    with pytest.raises(FetchError) as caught:
        DummyScraper(settings).fetch()

    assert caught.value.status_code == 404
    assert mock_urlopen.call_count == 1


def test_missing_scraper_name_raises_not_implemented(settings):
    class NoNameScraper(BaseScraper):
        endpoint = "https://api.bank-a.example"

    with pytest.raises(NotImplementedError, match="scraper_name"):
        NoNameScraper(settings)


def test_missing_endpoint_raises_not_implemented(settings):
    class NoEndpointScraper(BaseScraper):
        scraper_name = "bank_a"

    with pytest.raises(NotImplementedError, match="endpoint"):
        NoEndpointScraper(settings)


def test_requires_api_key_fails_when_missing():
    class AuthRequiredScraper(BaseScraper):
        scraper_name = "bank_missing"
        endpoint = "https://api.bank-missing.example"
        requires_api_key = True


    bare_settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)

    with pytest.raises(ScrapeError, match="API key required for scraper 'bank_missing'"):
        AuthRequiredScraper(bare_settings)


def test_requires_api_key_accepts_configured_key(settings):
    class AuthRequiredScraper(BaseScraper):
        scraper_name = "bank_a"
        endpoint = "https://api.bank-a.example"
        requires_api_key = True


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
    assert scraper.rate_limiter.listing_delay_seconds == pytest.approx(0.2)
    assert scraper.rate_limiter.detail_delay_seconds == pytest.approx(0.2)


def test_fetch_waits_with_the_requested_pace(settings):
    scraper = DummyScraper(settings)
    paces: list[str] = []
    scraper.rate_limiter.wait = lambda *, pace, should_stop=None: paces.append(pace)  # type: ignore[method-assign]
    with patch("utils.http_client.urlopen", return_value=_mock_urlopen_response()):
        scraper.fetch("/a")
        scraper.fetch("/b", pace="detail")
    assert paces == ["listing", "detail"]
