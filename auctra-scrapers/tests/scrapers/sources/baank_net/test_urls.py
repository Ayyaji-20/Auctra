from scrapers.sources.baank_net.urls import source_detail_url


def test_source_detail_url_includes_baanknet_path_hash() -> None:
    url = source_detail_url(298890)
    assert url == (
        "https://baanknet.com/property-detail/298890/"
        "583e9a99fae7d65ff7cc9ea6146b0cf11f1ff7c9"
    )
